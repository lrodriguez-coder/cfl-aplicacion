/* =============================================================================
   Prueba de navegador — el contrato de trabajo vale como carta (Leonard,
   22-dic-2026). El empleado temporal sube su contrato (6 meses, 1 año) en el
   casillero de la carta: vigente, vale aunque se haya firmado hace meses;
   terminado, se le pide el renovado. Una carta común sigue con sus 30 días.
   Formulario REAL en Chromium headless, red externa interceptada, datos
   ficticios.

     NODE_PATH=C:/Dev/cfl-platform-v2/node_modules/.pnpm/playwright@1.61.1/node_modules \
       node tests/contrato-como-carta.e2e.cjs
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


async function paso3ConCarta(browser, base, cartaOcr) {
  const { ctx, page } = await newPage(browser, base, { ocr: t => (t === 'carta' ? cartaOcr : {}) });
  await paso2(page, base, 6);
  await page.selectOption('[name="tipo_empleado"]', 'contrato');
  await page.selectOption('[name="frecuencia_salario"]', 'mensual');
  const hint = await page.evaluate(() => { const h = document.getElementById('cartaContratoHint'); return h && !h.hidden ? h.textContent : ''; });
  await page.fill('[name="fecha_ingreso_empleo"]', isoMonthsAgo(5));
  await page.fill('[name="fecha_fin_contrato"]', isoMonthsAhead(7));
  await page.click('#btnNext');
  await page.waitForSelector('.step[data-step="3"].active', { timeout: 5000 });
  await page.setInputFiles('[name="doc_carta_trabajo"]', { name: 'contrato-ficticio.pdf', mimeType: 'application/pdf', buffer: fakePdf(60 * 1024) });
  await page.waitForSelector('[data-preview-for="doc_carta_trabajo"] .ocr-status', { timeout: 10000 });
  await page.waitForTimeout(500);
  await page.click('#btnNext');
  await page.waitForTimeout(500);
  const err = await errorsText(page);
  await ctx.close();
  return { err, hint };
}

async function main() {
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await chromium.launch();
  try {
    // Contrato de 1 año firmado hace 5 meses, vigente 7 meses más.
    let r = await paso3ConCarta(browser, base, { tipo_detectado: 'employment_letter', es_contrato: true, tipo_empleo: 'temporal',
      fecha_emision_karta: isoMonthsAgo(5), fecha_inicio_empleo: isoMonthsAgo(5), fecha_fin_empleo: isoMonthsAhead(7), duracion_contrato_meses: 12 });
    check('con contrato: el paso 3 avisa que puede subir el contrato', /contrato de trabajo vigente/.test(r.hint), r.hint);
    check('contrato vigente firmado hace 5 meses: NO es "carta vieja"', !/últimos 30 días/.test(r.err), r.err.slice(0, 200));
    check('contrato vigente: tampoco "terminó"', !/terminó el/.test(r.err));
    check('contrato vigente: no es "documento incorrecto"', !/Carta de trabajo[^.]*incorrect/i.test(r.err));

    // El mismo contrato, pero ya terminado.
    r = await paso3ConCarta(browser, base, { tipo_detectado: 'employment_letter', es_contrato: true, tipo_empleo: 'temporal',
      fecha_emision_karta: isoMonthsAgo(14), fecha_fin_empleo: isoMonthsAgo(2) });
    check('contrato terminado hace 2 meses: lo dice y pide el renovado', /terminó el/.test(r.err) && /renovado/.test(r.err), r.err.slice(0, 220));

    // Una carta común de hace 5 meses: sigue frenada por los 30 días.
    r = await paso3ConCarta(browser, base, { tipo_detectado: 'employment_letter', es_contrato: false, fecha_emision_karta: isoMonthsAgo(5) });
    check('carta común de hace 5 meses: sigue siendo "carta vieja"', /últimos 30 días/.test(r.err), r.err.slice(0, 200));

    // Un contrato sin fecha de fin (indefinido) firmado hace 5 meses: no prueba empleo actual → 30 días.
    r = await paso3ConCarta(browser, base, { tipo_detectado: 'employment_letter', es_contrato: true, fecha_emision_karta: isoMonthsAgo(5), fecha_fin_empleo: null });
    check('contrato sin fecha de fin: rige la regla de los 30 días', /últimos 30 días/.test(r.err), r.err.slice(0, 200));
  } finally {
    await browser.close();
    srv.close();
  }
  console.log(failures ? failures + ' FAIL' : 'todo PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
