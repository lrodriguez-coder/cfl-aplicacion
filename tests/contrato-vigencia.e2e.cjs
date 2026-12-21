/* =============================================================================
   Prueba de navegador — contrato temporal (Leonard, 21-dic-2026).

   Al contrato temporal no se le pide el año con el empleador; se le pide la
   fecha de fin del contrato y el préstamo no puede durar más que el contrato.
   Al empleado fijo se le sigue pidiendo el año. Corre el formulario REAL en
   Chromium headless con toda la red externa interceptada; datos ficticios.

     NODE_PATH=C:/Dev/cfl-platform-v2/node_modules/.pnpm/playwright@1.61.1/node_modules \
       node tests/contrato-vigencia.e2e.cjs
============================================================================= */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const EMAIL = 'cliente.ficticio@example.com';

function serve() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures++;
}

let pdfSeq = 0;
function fakePdf(bytes) {
  const head = Buffer.from('%PDF-1.4\n% prueba ficticia ' + (++pdfSeq) + '\n');
  return Buffer.concat([head, Buffer.alloc(Math.max(0, bytes - head.length), 0x20)]);
}

// `opts.intake(body, n)` decides each intake answer; `opts.ocr(docType)` the
// OCR data. Everything else outside the local server is refused.
async function newPage(browser, base, opts) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const intakes = [];
  await page.route(url => !url.href.startsWith(base), async route => {
    const u = route.request().url();
    const body = () => JSON.parse(route.request().postData() || '{}');
    if (u.includes('/v1/public/email-verify/send')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, cooldown_seconds: 60 }) });
    }
    if (u.includes('/v1/public/email-verify/confirm')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, verified: true }) });
    }
    if (u.includes('/v1/public/ocr')) {
      const b = body();
      const tipo = { cedula: 'cedula', carta: 'employment_letter', payslip: 'payslip', id_adicional: 'paspoort' }[b.docType] || 'otro';
      const extra = (opts.ocr && opts.ocr(b.docType)) || {};
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: Object.assign({ tipo_detectado: tipo, fecha_vencimiento: '2031-01-01' }, extra) }) });
    }
    if (u.includes('/v1/public/intake')) {
      const b = body();
      intakes.push(b);
      const a = opts.intake ? opts.intake(b, intakes.length) : { status: 201, body: { ok: true, applicationNumber: 'CFL-PRUEBA', emailVerified: true } };
      if (a === 'hang') return; // never answered
      if (a === 'abort') return route.abort('failed');
      return route.fulfill({ status: a.status, contentType: 'application/json', body: JSON.stringify(a.body) });
    }
    if (u.includes('recaptcha') || u.includes('gstatic')) return route.abort();
    return route.fulfill({ status: 503, body: '' });
  });
  return { ctx, page, intakes };
}

// Straight to the submit handler, like the other e2e tests.
async function submit(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.step').forEach(s => s.classList.remove('active'));
    document.querySelector('.step[data-step="7"]').classList.add('active');
    document.querySelector('[name="acepta_terminos"]').checked = true;
    // The two consent boxes of their own (r14, Leonard 21-nov-2026): without them the form does not send.
    document.querySelector('[name="consentimiento_salud_aska"]').checked = true;
    document.querySelector('[name="consentimiento_buro"]').checked = true;
    if (!document.querySelector('[name="g-recaptcha-response"]')) {
      const ta = document.createElement('textarea');
      ta.name = 'g-recaptcha-response'; ta.value = 'token-ficticio'; ta.style.display = 'none';
      document.body.appendChild(ta);
    }
    document.querySelectorAll('[required]').forEach(el => { if (!el.closest('.step[data-step="7"]')) el.required = false; });
    document.getElementById('appForm').requestSubmit();
  });
}
const errorsText = page => page.evaluate(() => (document.getElementById('errors') || { textContent: '' }).textContent);
async function waitErrors(page) {
  const back = await page.waitForFunction(() => {
    const b = document.querySelector('#btnSubmit');
    return b && !b.disabled;
  }, null, { timeout: 15000 }).then(() => true, () => false);
  // The button never came back: the send is still hanging.
  if (!back) return '(sin respuesta: el botón sigue en "Enviando...")';
  return page.evaluate(() => (document.getElementById('errors') || { textContent: '' }).textContent);
}

async function verifyEmail(page) {
  await page.evaluate(email => {
    const i = document.querySelector('[name="email"]');
    i.value = email;
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('emailVerifyBtn').click();
  }, EMAIL);
  await page.waitForFunction(() => !document.getElementById('emailVerifyPanel').hidden, null, { timeout: 5000 });
  await page.evaluate(() => {
    document.getElementById('emailVerifyCode').value = '123456';
    document.getElementById('emailVerifyConfirmBtn').click();
  });
  await page.waitForFunction(() => !document.getElementById('emailVerifySuccess').hidden, null, { timeout: 5000 });
}

async function goToStep2(page, base, lang) {
  await page.goto(base + '/index.html?lang=' + (lang || 'es'));
  await page.selectOption('[name="proposito_categoria"]', 'vakashon');
  await page.click('#btnNext');
  await page.waitForSelector('.step[data-step="2"].active');
}

function isoMonthsAgo(n) {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return d.toISOString().slice(0, 10);
}


function isoMonthsAhead(n) {
  const d = new Date();
  d.setMonth(d.getMonth() + n);
  return d.toISOString().slice(0, 10);
}
const activeStep = page => page.evaluate(() => document.querySelector('.step.active').dataset.step);

async function paso2(page, base, plazo) {
  await page.goto(base + '/index.html?lang=es');
  await page.selectOption('[name="proposito_categoria"]', 'vakashon');
  await page.selectOption('[name="plazo_meses"]', String(plazo));
  await page.click('#btnNext');
  await page.waitForSelector('.step[data-step="2"].active');
  await page.setInputFiles('[name="doc_cedula"]', { name: 'cedula-ficticia.pdf', mimeType: 'application/pdf', buffer: fakePdf(80 * 1024) });
  await page.waitForSelector('[data-preview-for="doc_cedula"] .ocr-status[data-kind="ok"]', { timeout: 10000 });
}

async function main() {
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await chromium.launch();
  try {
    // ---- requisitos del paso 1
    {
      const { ctx, page } = await newPage(browser, base, {});
      await page.goto(base + '/index.html?lang=es');
      await page.waitForFunction(() => /Contrato temporal/.test((document.getElementById('requisitosNote') || { textContent: '' }).textContent), null, { timeout: 5000 }).catch(() => {});
      const req = await page.evaluate(() => (document.getElementById('requisitosNote') || { textContent: '' }).textContent);
      check('requisitos: fijo 1 año, contrato no más que el contrato', /Empleo fijo: al menos 1 año/.test(req) && /no puede durar más que su contrato/.test(req), req.replace(/\s+/g, ' ').slice(0, 200));
      await ctx.close();
    }

    // ---- contrato: sin año, con fecha de fin
    {
      const { ctx, page } = await newPage(browser, base, {});
      await paso2(page, base, 12);
      await page.selectOption('[name="tipo_empleado"]', 'contrato');
      await page.selectOption('[name="frecuencia_salario"]', 'mensual');
      const fin = await page.evaluate(() => { const f = document.querySelector('[name="fecha_fin_contrato"]'); return { shown: f.offsetParent !== null, req: f.required }; });
      check('contrato: se pide la fecha de fin (obligatoria)', fin.shown && fin.req, JSON.stringify(fin));
      await page.fill('[name="fecha_ingreso_empleo"]', isoMonthsAgo(2));

      // 12 meses pedidos, contrato que termina en 8: no avanza, dice el máximo.
      await page.fill('[name="fecha_fin_contrato"]', isoMonthsAhead(8));
      await page.click('#btnNext');
      await page.waitForTimeout(400);
      let err = await errorsText(page) || await page.evaluate(() => document.body.innerText);
      check('contrato 8 meses, plazo 12: no avanza', await activeStep(page) === '2');
      check('contrato 8 meses, plazo 12: dice el plazo máximo (8)', /plazo máximo para usted es de 8 meses/.test(err), err.replace(/\s+/g, ' ').slice(0, 220));
      check('contrato: 2 meses en la empresa NO da el error del año', !/al menos 1 año con su empleador actual/.test(err));

      // Contrato que ya terminó.
      await page.fill('[name="fecha_fin_contrato"]', isoMonthsAgo(1));
      await page.click('#btnNext');
      await page.waitForTimeout(400);
      err = await errorsText(page) || '';
      check('contrato vencido: no avanza y lo dice', await activeStep(page) === '2' && /ya pasó/.test(err), err.slice(0, 160));

      // Contrato de 3 meses: no cabe ni el plazo más corto (6).
      await page.fill('[name="fecha_fin_contrato"]', isoMonthsAhead(3));
      await page.click('#btnNext');
      await page.waitForTimeout(400);
      err = await errorsText(page) || '';
      check('contrato 3 meses: el plazo más corto es de 6', await activeStep(page) === '2' && /plazo más corto es de 6 meses/.test(err), err.slice(0, 200));

      // Contrato de 14 meses con plazo 12: avanza aunque lleve 2 meses.
      await page.fill('[name="fecha_fin_contrato"]', isoMonthsAhead(14));
      await page.click('#btnNext');
      await page.waitForSelector('.step[data-step="3"].active', { timeout: 5000 }).catch(() => {});
      check('contrato 14 meses, plazo 12, 2 meses en la empresa: avanza', await activeStep(page) === '3');

      // Fijo: la fecha de fin se esconde y se vacía; el año se sigue pidiendo.
      await page.click('#btnPrev').catch(() => {});
      await page.waitForSelector('.step[data-step="2"].active', { timeout: 5000 }).catch(() => {});
      await page.selectOption('[name="tipo_empleado"]', 'fijo');
      const fijo = await page.evaluate(() => { const f = document.querySelector('[name="fecha_fin_contrato"]'); return { shown: f.offsetParent !== null, req: f.required, val: f.value }; });
      check('fijo: la fecha de fin no se pide y se vacía', !fijo.shown && !fijo.req && fijo.val === '', JSON.stringify(fijo));
      await page.click('#btnNext');
      await page.waitForTimeout(400);
      err = await errorsText(page) || await page.evaluate(() => document.body.innerText);
      check('fijo con 2 meses: sigue sin avanzar por el año', await activeStep(page) === '2' && /al menos 1 año con su empleador actual/.test(err));
      await ctx.close();
    }

    // ---- lo que viaja al API, y el rechazo del API traducido
    {
      const { ctx, page, intakes } = await newPage(browser, base, {
        intake: () => ({ status: 400, body: { error: { code: 'LOAN_OUTLASTS_CONTRACT', message: 'El préstamo no puede durar más que el contrato: termina el 2027-01-01, plazo máximo 6 meses' } } }),
      });
      await paso2(page, base, 12);
      await page.selectOption('[name="tipo_empleado"]', 'contrato');
      await page.fill('[name="fecha_fin_contrato"]', isoMonthsAhead(14));
      await verifyEmail(page);
      await submit(page);
      const err = await waitErrors(page);
      const sent = intakes[0] || {};
      const form = sent.form || sent;
      check('el formulario manda fecha_fin_contrato al API', form.fecha_fin_contrato === isoMonthsAhead(14), JSON.stringify(form.fecha_fin_contrato));
      check('rechazo del API: texto del cliente, nunca el crudo', /no puede durar más que su contrato/.test(err) && !/2027-01-01/.test(err), err.slice(0, 200));
      await ctx.close();
    }
  } finally {
    await browser.close();
    srv.close();
  }
  console.log(failures ? failures + ' FAIL' : 'todo PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
