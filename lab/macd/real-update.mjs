// SCRATCH, CI only: RULE.txt REAL. Orca's own updater downloads and installs; NEW is the hourly it starts from.
// Run as `real-update.mjs updater`: that word turns off mac-app.mjs's check that the version never changes.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'
import { chat, installBefore } from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { LAB, UD, APP, DOMAIN, WORK, say, verdict, sh, until, alive, terms, file, got } = m
const FROM = process.env.NEW
const TO = '1.4.330-hourly.202612312101'
const ROUNDS = 5
// CI only: a hidden window may hold back what a user would see.
const shown = { ORCA_BACKGROUND_LAUNCH: '' }
const appVersion = () =>
  sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`)
const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]
const run = (program, args) =>
  new Promise((ok) => {
    const env = { ...process.env, ORCA_BACKGROUND_LAUNCH: '1', ORCA_TELEMETRY_DISABLED: '1' }
    execFile(program, args, { env, cwd: WORK, timeout: 20_000, maxBuffer: 1 << 24 }, (_, stdout) =>
      ok(stdout)
    )
  })
const cli = async (...args) => {
  try {
    return JSON.parse(await run(join(APP, 'Contents/Resources/bin/orca'), [...args, '--json']))
  } catch {
    return { ok: false, error: { code: 'no answer' } }
  }
}

async function windowPage() {
  const answers = await fetch('http://127.0.0.1:9333/json').then(
    (r) => r.json(),
    () => []
  )
  if (!answers.some((t) => t.type === 'page' && !/devtools/.test(t.url))) {
    return null
  }
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = browser
    .contexts()[0]
    .pages()
    .find((x) => !/devtools/.test(x.url()))
  return page ? { browser, page } : (await browser.close(), null)
}

/** The old screen is 20 green rows, so its share of the window tells whether it is there. */
async function look(page) {
  const png = await page.screenshot({ timeout: 10_000 })
  const { data } = PNG.sync.read(png)
  let green = 0
  for (let i = 0; i < data.length; i += 16) {
    green += data[i + 1] > data[i] + 40 && data[i + 1] > data[i + 2] + 40 ? 1 : 0
  }
  const dom = await page.evaluate(() => ({
    restoring: Boolean(document.querySelector('[data-terminal-restoring-placeholder]')),
    panes: [...document.querySelectorAll('.xterm')].filter((e) => e.checkVisibility()).length,
    said: [...document.querySelectorAll('[role=alert],[role=status],[data-sonner-toast]')]
      .map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 120))
      .filter(Boolean)
  }))
  return { png, share: green / (data.length / 16), ...dom }
}

async function typeInWindow(page, text) {
  await page.locator('.xterm-helper-textarea:visible').last().focus({ timeout: 500 })
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
}

/** The app as a user has it before the update: t1 fills the visible pane, t2 is for the CLI. */
async function before(runtime, withChat) {
  installBefore(FROM)
  m.forget()
  await m.profile()
  m.policy(1000, runtime === 'node')
  await m.open()
  m.cli(['repo', 'add', '--path', WORK, '--json'])
  await m.term('first')
  if (runtime === 'bun') {
    await m.download()
    m.forget()
    await m.restart()
    await m.term('second')
  }
  m.forget()
  await m.quit()
  await m.open(shown)
  await m.term('t1')
  await m.term('t2')
  const old = await m.only(runtime)
  verdict(
    old.runtime === runtime,
    `UNANSWERED unless true: starts on ${runtime}`,
    JSON.stringify(old)
  )
  const agent = withChat ? await chat(old.pid) : 0
  const { browser, page } = await until(windowPage, 60_000)
  for (const name of [/not now/i, /got it/i]) {
    await page
      .getByRole('button', { name })
      .first()
      .click({ timeout: 3000 })
      .catch(() => {})
  }
  await page
    .getByText('master', { exact: true })
    .first()
    .click({ timeout: 4000 })
    .catch(() => {})
  m.cli(['terminal', 'switch', '--terminal', terms.t1.handle, '--json'])
  await m.type('t1', `clear; for i in {1..20}; do printf '\\e[42m%-70s\\e[0m\\n' OLD-$i; done`)
  await delay(4000)
  const seen = await look(page)
  rmSync(file('window'), { force: true })
  await typeInWindow(page, `echo $$ > ${file('window')}`)
  const works = await until(() => got('window'), 10_000, 100)
  verdict(
    seen.share > 0.03 && Number(works) === terms.t1.pid,
    'UNANSWERED unless true: the window shows the green screen of t1 and takes typing',
    `share ${seen.share.toFixed(3)}, ${works} of ${terms.t1.pid}`
  )
  await browser.close()
  return { old, agent, share: seen.share }
}

/** Orca's own updater: check, download, prepare; it installs when the app quits. */
async function update(runtime) {
  const status = async () => (await m.page('window.api.updater.getStatus()')).value ?? {}
  await m.page(`window.api.updater.check({ channel: 'hourly', targetTag: 'v${TO}' })`)
  const offer = await until(
    async () => {
      const x = await status()
      return ['available', 'downloaded', 'error'].includes(x.state) && x
    },
    120_000,
    1000
  )
  await m.page('window.api.updater.download()')
  const done = await until(
    async () => {
      const x = await status()
      return ['downloaded', 'error'].includes(x.state) && x
    },
    900_000,
    2000
  )
  const prepared = () => m.ready().some((r) => readFileSync(r, 'utf8').startsWith(TO))
  if (runtime === 'bun') {
    await until(prepared, 240_000, 1000)
  }
  verdict(
    done?.state === 'downloaded' && prepared() === (runtime === 'bun'),
    `UNANSWERED unless true: downloaded by Orca, next Bun helper ${runtime === 'bun' ? '' : 'not '}ready`,
    `${JSON.stringify(offer).slice(0, 150)} ${JSON.stringify(done).slice(0, 150)} ready ${prepared()}`
  )
  await m.quit()
  const swapped = await until(
    () => appVersion() === TO && !sh('/usr/bin/pgrep -x ShipIt'),
    300_000,
    500
  )
  await delay(3000)
  verdict(
    swapped && !m.appPid(),
    'UNANSWERED unless true: Orca installed it when it quit',
    `${appVersion()}, running ${m.appPid()}`
  )
}

/** When codesign --verify ran, seen every 0.2 s. */
async function watchCodesign(from, over) {
  const seen = []
  while (!over()) {
    const list = await run('/bin/ps', ['axww', '-o', 'args='])
    if (/^\/usr\/bin\/codesign --verify/m.test(list)) {
      seen.push(Date.now() - from)
    }
    await delay(200)
  }
  return seen
}

async function typeByCli(from, over) {
  rmSync(file('cli'), { force: true })
  const refused = {}
  while (!over()) {
    const list = await cli('terminal', 'list')
    const hit = (list.result?.terminals ?? []).find(
      (x) => x.title === 't2' || x.handle === terms.t2.handle
    )
    const handle = hit?.handle ?? terms.t2.handle
    const text = `echo $$ > ${file('cli')}`
    const sent = await cli('terminal', 'send', '--terminal', handle, '--text', text, '--enter')
    if (sent.ok && (await until(() => got('cli'), 1000, 50))) {
      return { at: Date.now() - from, refused }
    }
    const code = sent.ok ? 'sent, not run' : sent.error?.code
    refused[code] = (refused[code] ?? 0) + 1
  }
  return { at: null, refused }
}

async function watchWindow(from, over, share, tag) {
  const states = []
  const sent = []
  let ui = null
  let lastTyped = 0
  while (!over()) {
    ui ??= await windowPage().catch(() => null)
    const x = ui && (await look(ui.page).catch(() => null))
    const what = !x
      ? 'no window'
      : x.share > share / 2
        ? 'old screen'
        : x.restoring
          ? 'Restoring terminal'
          : x.panes
            ? 'empty pane'
            : 'no terminal area'
    if (states.at(-1)?.what !== what) {
      states.push({ at: Date.now() - from, what, said: x?.said })
      if (x) {
        writeFileSync(
          join(LAB, `real-${tag}-${states.length}-${what.replaceAll(' ', '-')}.png`),
          x.png
        )
      }
    }
    if (x?.panes && Date.now() - lastTyped > 1000) {
      lastTyped = Date.now()
      const n = sent.length
      const ok = await typeInWindow(ui.page, `echo ${n} $$ >> ${file('window')}`).then(
        () => true,
        () => false
      )
      if (ok) {
        sent.push(lastTyped - from)
      }
    }
    await delay(150)
  }
  await ui?.browser.close().catch(() => {})
  return { states, sent }
}

async function one(runtime, withChat, round) {
  const cell = `${runtime}${withChat ? '+chat' : ''}`
  const tag = `${cell}-${round}`
  say(`REAL #### ${tag}`)
  const was = await before(runtime, withChat)
  await update(runtime)
  rmSync(file('window'), { force: true })
  sh(`/bin/launchctl bootout ${DOMAIN}/orca-lab-app 2>/dev/null; sleep 1`)
  const from = Date.now()
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, join(LAB, 'app.plist')])
  let done = false
  const over = () => done || Date.now() - from > 120_000
  const windowTyped = until(() => got('window') && Date.now() - from, 120_000, 50)
  const watching = Promise.all([watchCodesign(from, over), watchWindow(from, over, was.share, tag)])
  const typed = await typeByCli(from, over)
  const windowAt = await windowTyped
  await delay(1500)
  done = true
  const [signing, { states, sent }] = await watching
  const arrived = got('window').split('\n').filter(Boolean)
  const log = join(UD, 'logs', 'daemon.log')
  const started = (existsSync(log) ? readFileSync(log, 'utf8') : '')
    .split('\n')
    .filter((l) => l.includes('"startup"'))
    .map((l) => Date.parse(JSON.parse(l).ts) - from)
    .find((ms) => ms > 0)
  await until(() => withChat || !alive(was.old.pid), 20_000)
  const services = m.daemons()
  const result = {
    cell,
    round,
    cliMs: typed.at,
    windowMs: windowAt || null,
    codesignMs: signing.length ? signing.at(-1) - signing[0] + 200 : 0,
    codesignFrom: signing[0] ?? null,
    serviceStartedMs: started ?? null,
    refused: typed.refused,
    states,
    windowSent: sent,
    windowArrived: arrived.map((l) => Number(l.split(' ')[0]))
  }
  say(`REAL ${JSON.stringify(result)}`)
  const next = services.find((d) => d.pid !== was.old.pid)
  const kept = withChat ? alive(was.old.pid) && alive(was.agent) : !alive(was.old.pid)
  verdict(
    typed.at &&
      windowAt &&
      Number(got('cli')) === terms.t2.pid &&
      arrived.every((l) => Number(l.split(' ')[1]) === terms.t1.pid) &&
      next?.runtime === runtime &&
      kept,
    `${tag}: same shells, new service on ${runtime}, ${withChat ? 'old service and chat live on' : 'old service ended'}`,
    `cli ${got('cli')} of ${terms.t2.pid}, window ${arrived.at(-1)} of ${terms.t1.pid}, old ${was.old.pid} ${alive(was.old.pid)}, chat ${was.agent}, ${JSON.stringify(services)}`
  )
  await m.quit()
  await m.stopEverything()
  return result
}

const results = []
say(`#### real update ${FROM} to ${TO} on macOS ${sh('sw_vers -productVersion')} ${process.arch}`)
try {
  // RULE.txt REAL: Intel measures Bun only.
  const runtimes = process.arch === 'x64' ? ['bun'] : ['bun', 'node']
  const cells = runtimes.flatMap((r) => [false, true].map((c) => [r, c]))
  for (let round = 0; round < ROUNDS; round++) {
    for (const [runtime, withChat] of round % 2 ? cells.toReversed() : cells) {
      results.push(await one(runtime, withChat, round))
    }
    // A fault of the script would repeat in every round.
    if (round === 0 && m.failures()) {
      break
    }
  }
} catch (e) {
  verdict(false, 'ended early', e.stack)
}
for (const cell of new Set(results.map((r) => r.cell))) {
  for (const key of ['cliMs', 'windowMs', 'codesignMs', 'serviceStartedMs']) {
    const list = results.filter((r) => r.cell === cell).map((r) => r[key])
    say(`REAL ${cell} ${key}: ${list.join(' ')}, median ${median(list)}`)
  }
}
await m.stopEverything()
sh(`cp -R "${UD}/logs" "${LAB}/logs-real" 2>/dev/null`)
say(`real update: ${m.failures() ? `${m.failures()} FAILED` : 'all passed'}`)
process.exit(m.failures() ? 1 : 0)
