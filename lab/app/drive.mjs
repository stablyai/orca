/* Scratch, never merged: the published 1.4.324 app with local terminals, on Node, Node fast path and Bun. */
/* oxlint-disable max-lines -- scratch driver */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { dump } from './inside.mjs'
const { chromium } = createRequire(process.env.PW ?? import.meta.url)('playwright-core')
export const { ARM, OUT, LABHOME: HOME, DISPLAY } = process.env
export let APP = process.env.APPBIN
export const setApp = (a) => (APP = a)
const MAC = process.platform === 'darwin'
if (MAC && process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('Macs only on CI')
}
export const UD = MAC ? `${HOME}/Library/Application Support/orca` : `${HOME}/.config/orca`,
  HERE = import.meta.dirname
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const T0 = Date.now()
export const log = (...a) => {
  const l = `${((Date.now() - T0) / 1000).toFixed(1).padStart(7)} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`
  console.log(l)
  fs.appendFileSync(`${OUT}/driver.log`, `${l}\n`)
}
export async function until(what, f, ms = 30000, every = 100) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try {
      const v = await f()
      if (v) {
        return v
      }
      last = v
    } catch (e) {
      last = e
    }
    if (Date.now() > end) {
      throw new Error(
        `timed out waiting for ${what}: ${last instanceof Error ? last.message.slice(0, 300) : JSON.stringify(last)}`
      )
    }
    await sleep(every)
  }
}
export const must = (c, m) => {
  if (!c) {
    throw new Error(m)
  }
}
export const sh = (c, ok = true) => {
  const r = spawnSync('bash', ['-c', c], { encoding: 'utf8', timeout: 60000 })
  if (ok && r.status) {
    throw new Error(`${c.slice(0, 80)}: ${r.stderr.slice(0, 200)}`)
  }
  return r.stdout.trim()
}
const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8')
  } catch {
    return ''
  }
}

// Policies: written to the profile's cache with a high revision; the live address does not resolve here.
const PUBLIC = {
  'macos-daemon': { killSwitch: true, rolloutPercent: 0 },
  'macos-computer-sidecar': { rolloutPercent: 0 },
  'terminal-daemon': { killSwitch: true, rolloutPercent: 0 }
}
const EXTRA = {
  node: {},
  fast: { 'node-terminal-fast-path': { rolloutPercent: 100 } },
  // All three names: an app reads only the one it knows for its install and chip.
  bun: Object.fromEntries(
    ['linux-daemon-v4', 'linux-daemon-appimage-v4', 'linux-daemon-appimage-arm64-v4'].map((n) => [
      n,
      { rolloutPercent: 0 }
    ])
  ),
  fast0: { 'node-terminal-fast-path': { rolloutPercent: 0 } }
}
// Reports go to lab/app/catch.mjs on this machine; refuses to start unless their address points here.
const CAPTURE = process.env.LAB_CAPTURE === '1'
if (CAPTURE) {
  const to = spawnSync('getent', ['ahosts', 'us.i.posthog.com'], { encoding: 'utf8' }).stdout
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    !to ||
    to.split('\n').some((l) => l && !l.startsWith('127.0.0.1'))
  ) {
    throw new Error('reports would leave this machine')
  }
}
let revision = 9000
export function policy(arm) {
  fs.mkdirSync(UD, { recursive: true })
  revision++
  for (const c of ['next', 'stable']) {
    fs.writeFileSync(
      `${UD}/bun-aot-policy-v2-${c}.json`,
      JSON.stringify({
        revision,
        rolloutPercent: 0,
        platforms: { darwin: 100, 'darwin-pre-14.6': 100, linux: 100, win32: 100 }
      })
    )
    fs.writeFileSync(
      `${UD}/bun-aot-staged-helpers-policy-${c}.json`,
      JSON.stringify({ revision, helpers: { ...PUBLIC, ...EXTRA[arm] } })
    )
  }
}
export function profile({ optIn = true } = {}) {
  fs.mkdirSync(`${HOME}/proj`, { recursive: true })
  fs.mkdirSync(`${HOME}/run`, { recursive: true, mode: 0o700 })
  fs.mkdirSync(UD, { recursive: true })
  fs.writeFileSync(`${HOME}/proj/readme.txt`, 'made up\n')
  fs.writeFileSync(`${HOME}/.bashrc`, "PS1='$ '\nHISTFILE=\n")
  if (MAC) {
    fs.writeFileSync(
      `${HOME}/.bash_profile`,
      'export BASH_SILENCE_DEPRECATION_WARNING=1\n. ~/.bashrc\n'
    )
  }
  fs.writeFileSync(
    `${UD}/orca-data.json`,
    JSON.stringify({
      settings: {
        uiLanguage: 'en',
        defaultTuiAgent: 'blank',
        terminalGpuAcceleration:
          process.env.GPU === '1' ? 'on' : process.env.GPU === 'auto' ? 'auto' : 'off',
        sidebarSectionsIntro: 'dismissed',
        experimentalBunAotRuntime: optIn,
        telemetry: {
          optedIn: CAPTURE,
          installId: '00000000-0000-4000-8000-000000000000',
          existedBeforeTelemetryRelease: false
        }
      },
      onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
      ui: {
        contextualToursAutoEligible: false,
        contextualToursSeenIds: [
          'workspace-board',
          'browser',
          'browser-extensions',
          'tasks',
          'automations',
          'workspace-creation'
        ],
        browserImportHintHidden: true,
        worktreeCardsIntroNoticeSeen: true
      },
      repos: []
    })
  )
}
/** What really runs, from /proc. Only processes that carry this profile. */
export function procs() {
  const all = []
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue
    }
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')
      if (!cmd) {
        continue
      }
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'),
        f = st.slice(st.lastIndexOf(')') + 2).split(' ')
      let exe = ''
      try {
        exe = fs.readlinkSync(`/proc/${pid}/exe`)
      } catch {}
      all.push({
        pid: +pid,
        ppid: +f[1],
        exe,
        cmd,
        ticks: +f[11] + +f[12],
        start: +f[19],
        tty: +f[4]
      })
    } catch {}
  }
  return all
}
export const pss = (pid) => +(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0)
export function daemon() {
  const all = procs()
  const d = all.filter(
    (p) =>
      /daemon-entry/.test(p.cmd) &&
      p.cmd.includes(UD) &&
      !/relay/.test(p.cmd) &&
      !/systemd-run|\/bin\/sh|fd-clos/.test(p.cmd.slice(0, 60))
  )
  const kind = (p) =>
    /orca-runtime( \(deleted\))?$/.test(p.exe)
      ? 'bun'
      : /orca-ide|\/node/.test(p.exe)
        ? 'node'
        : p.exe
  const host = all.filter(
    (p) =>
      /orca-terminal-host/.test(p.exe) && (p.cmd.includes(UD) || d.some((x) => x.pid === p.ppid))
  )
  return {
    list: d.map((p) => ({
      pid: p.pid,
      kind: kind(p),
      exe: p.exe,
      start: p.start,
      ticks: p.ticks,
      mb: Math.round(pss(p.pid) / 102.4) / 10
    })),
    hosts: host.map((p) => ({ pid: p.pid, mb: Math.round(pss(p.pid) / 102.4) / 10 })),
    all,
    d
  }
}
export const brief = () => {
  const d = daemon()
  return {
    daemon: d.list.map((x) => `${x.kind}:${x.pid}`).join(' ') || 'none',
    hosts: d.hosts.map((x) => x.pid).join(' ')
  }
}
export function wantArm(arm) {
  const d = daemon()
  must(d.list.length === 1, `daemons: ${JSON.stringify(d.list)}`)
  must(
    d.list[0].kind === (arm === 'bun' ? 'bun' : 'node'),
    `daemon is ${JSON.stringify(d.list[0])}, arm ${arm}`
  )
  return d.list[0]
}
export const markers = () =>
  sh(
    `cd ${UD}/runtime/bun-aot-failures 2>/dev/null && for f in *; do echo "$f=$(cat "$f")"; done`,
    false
  )
export const appLog = () =>
  `${read(`${OUT}/app-${app.n}.log`)}\n${sh(`cat ${UD}/logs/*.log ${UD}/logs/*/*.log 2>/dev/null | tail -c 3000000`, false)}`
export const keepLogs = (name) =>
  sh(
    `mkdir -p ${OUT}/logs-${name}; cp -r ${UD}/logs/. ${OUT}/logs-${name}/ 2>/dev/null; ls -R ${UD}/logs | head -30`,
    false
  )
/** Interactive shells: a bash with a terminal. */
export const pids = () =>
  procs()
    .filter((p) => p.exe.endsWith('/bash') && p.tty)
    .map((p) => p.pid)
    .sort((a, b) => a - b)
    .join(' ')
export const daemonLines = () =>
  [
    ...new Set(
      appLog()
        .split('\n')
        .filter((l) => /\[daemon|bun-aot|handover/i.test(l))
        .map((l) => l.slice(0, 260))
    )
  ].slice(-14)

export const app = { n: 0 }
const env = () => ({
  HOME,
  PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/bash',
  USER: process.env.USER || 'tester',
  ...(MAC ? { LOGNAME: process.env.USER, TMPDIR: process.env.TMPDIR } : {}),
  DISPLAY,
  XDG_RUNTIME_DIR: process.env.LAB_XDG || `${HOME}/run`,
  ...(process.env.DBUS_SESSION_BUS_ADDRESS
    ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
    : {}),
  ORCA_BACKGROUND_LAUNCH: '1',
  ...(CAPTURE ? {} : { ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' }),
  ...JSON.parse(process.env.LAB_ENV || '{}')
})
const FLAGS = MAC
  ? [
      '--remote-debugging-port=0',
      '--password-store=basic',
      '--use-mock-keychain',
      '-ApplePersistenceIgnoreState',
      'YES'
    ]
  : [
      '--ozone-platform=x11',
      ...(process.env.GPU === '1'
        ? [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist'
          ]
        : ['--disable-gpu', '--disable-gpu-compositing', '--in-process-gpu']),
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      '--password-store=basic',
      ...(process.env.NO_SANDBOX ? ['--no-sandbox'] : [])
    ]
if (CAPTURE || process.env.FEED) {
  FLAGS.push('--ignore-certificate-errors')
}
// Which build each start ran. The file is read past the page cache, so the check does not warm what is measured.
const FILE = process.env.APPFILE || '/opt/Orca/orca-ide'
export const starts = []
export const stamp = async () => {
  const s = starts.at(-1)
  s.version ??= await api('window.api.updater.getVersion()').catch((e) =>
    String(e.message).slice(0, 80)
  )
  s.update = sh(
    `find '${HOME}/.cache' -path '*pending*' -type f -name '*.AppImage' 2>/dev/null | head -1`,
    false
  )
  fs.writeFileSync(`${OUT}/starts.jsonl`, starts.map((x) => `${JSON.stringify(x)}\n`).join(''))
  return s
}
/** One file and one version over all starts, and no update downloaded; else the session is invalid. */
export const oneBuild = async () => {
  const last = await stamp()
  must(
    starts.every((s) => s.sha === last.sha && s.version === last.version && !s.update),
    `not one build: ${JSON.stringify(starts)}`
  )
  return { sha: last.sha, version: last.version, starts: starts.length }
}
export async function start({ foreground = true } = {}) {
  const n = ++app.n
  starts.push({
    n,
    sha: sh(`dd if='${FILE}' iflag=direct bs=4M status=none | sha256sum`).slice(0, 64)
  })
  fs.rmSync(`${UD}/DevToolsActivePort`, { force: true })
  const fd = fs.openSync(`${OUT}/app-${n}.log`, 'w')
  app.at = Date.now()
  app.child = spawn(APP, FLAGS, {
    detached: true,
    stdio: ['ignore', fd, fd],
    cwd: HOME,
    env: env()
  })
  app.child.on('exit', (c, s) => log(`app ${n} exited`, c, s))
  const port = await until(
    'devtools port',
    () => read(`${UD}/DevToolsActivePort`).split('\n')[0],
    60000,
    20
  )
  app.browser = await until(
    'CDP',
    () => chromium.connectOverCDP(`http://127.0.0.1:${port}`),
    30000,
    200
  )
  app.page = await until(
    'main window',
    async () => {
      for (const p of app.browser.contexts().flatMap((c) => c.pages())) {
        if (
          await p
            .evaluate(
              () =>
                typeof window.api?.settings?.get === 'function' &&
                !!document.querySelector('#root')?.children.length
            )
            .catch(() => false)
        ) {
          return p
        }
      }
    },
    60000,
    50
  )
  app.page.setDefaultTimeout(15000)
  if (foreground) {
    // Paints only when opened by the user; the display is a private virtual one.
    const { ORCA_BACKGROUND_LAUNCH: _h, ...e } = env()
    spawnSync(
      APP,
      FLAGS.filter((f) => !f.includes('debugging')),
      { env: e, cwd: HOME, timeout: 20000 }
    )
  }
  await app.page.setViewportSize({ width: 1600, height: 1000 })
  log(`app ${n} started`, Date.now() - app.at, 'ms')
}
export async function quit() {
  const t = Date.now(),
    gone = () => app.child.exitCode !== null || app.child.signalCode !== null
  await stamp()
  process.kill(app.child.pid, 'SIGTERM')
  await until('app exit', gone, 20000).catch(async () => {
    await shot('quit-waits')
    await app.page
      .getByRole('button', { name: /^(Quit|Quit anyway|Close|Don't Save)/ })
      .first()
      .click({ timeout: 3000 })
      .catch(() => {})
    await until('app exit', gone, 45000)
  })
  void app.browser.close().catch(() => {})
  log('app quit', Date.now() - t, 'ms')
  await sleep(1500)
}
const p = () => app.page
export const api = (e, a) => p().evaluate(`(async (arg) => (${e}))(${JSON.stringify(a ?? null)})`)
export async function shot(name) {
  try {
    const c = await p().context().newCDPSession(p())
    const n = setInterval(
      () =>
        p()
          .evaluate(() => {
            document.body.style.opacity = document.body.style.opacity === '0.999' ? '1' : '0.999'
          })
          .catch(() => {}),
      150
    )
    const r = await Promise.race([c.send('Page.captureScreenshot', { format: 'png' }), sleep(8000)])
    clearInterval(n)
    if (r) {
      fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'))
    }
    await c.detach()
    return r && crypto.createHash('md5').update(r.data).digest('hex')
  } catch (e) {
    log('no screenshot', e.message.slice(0, 100))
  }
}
export const results = []
export async function step(name, f, { fatal = false } = {}) {
  const r = { step: name, ok: false, notes: {} },
    t = Date.now()
  try {
    await f(r.notes)
    r.ok = true
  } catch (e) {
    r.error = String(e.message ?? e).slice(0, 900)
  }
  r.ms = Date.now() - t
  results.push(r)
  log(r.ok ? 'PASS' : 'FAIL', name, r.ms, 'ms', r.notes, r.error ?? '')
  if (!r.ok || process.env.SHOTS) {
    await shot(
      `${String(results.length).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 50)}`
    )
  }
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ arm: ARM, results }, null, 1))
  if (!r.ok && fatal) {
    log('stopping')
    process.exitCode = 2
    throw new Error('fatal step failed')
  }
}

// UI
export const tabs = () => p().locator('[data-testid="sortable-tab"]:visible')
const active = () => p().locator('[data-testid="sortable-tab"][data-active="true"]:visible').first()
const pane = async () =>
  p()
    .locator(
      `.terminal-pane-root[data-terminal-tab-id="${await active().getAttribute('data-tab-id')}"]`
    )
    .first()
export async function clear() {
  for (
    let i = 0;
    i < 4 &&
    (await p()
      .locator('[role=dialog]:visible, [role=menu]:visible, [role=alertdialog]:visible')
      .count());
    i++
  ) {
    await p().keyboard.press('Escape')
    await sleep(200)
  }
  for (const n of ['Got it', 'Skip', 'Restart later', 'Not now']) {
    const b = p().getByRole('button', { name: n, exact: true }).first()
    if (await b.isVisible().catch(() => false)) {
      await b.click({ timeout: 2000 }).catch(() => {})
    }
  }
}
export async function openProject() {
  const row = p().locator('[role=option][data-worktree-id]').first()
  if (!(await row.isVisible().catch(() => false))) {
    const r = await api('window.api.repos.list()')
    if (!JSON.stringify(r).includes(`${HOME}/proj`)) {
      log(
        'add',
        JSON.stringify(
          await api('window.api.repos.add(arg)', { path: `${HOME}/proj`, kind: 'folder' })
        ).slice(0, 200)
      )
      await p().reload()
      await sleep(2500)
    }
    await row.waitFor({ timeout: 20000 })
  }
  await sleep(1500)
  await clear()
  await row.click().catch(async () => {
    await clear()
    await row.click()
  })
}
export const term = () => p().locator('.terminal-pane-root:visible .xterm:visible').first()
export async function newTerminal(wait = 1200) {
  const n = await tabs().count()
  await p().keyboard.press(MAC ? 'Meta+t' : 'Control+t')
  await until('new tab', async () => (await tabs().count()) > n)
  await term().waitFor()
  await sleep(wait)
}
export async function type(text, enter = true) {
  if (await p().locator('[role=dialog]:visible').count()) {
    await clear()
  }
  await (await pane()).locator('.xterm').first().click()
  await p().keyboard.type(text, { delay: 3 })
  if (enter) {
    await p().keyboard.press('Enter')
  }
}
export const screen = async () =>
  (await (await pane()).locator('.xterm-rows').first().innerText()).replaceAll('\u00a0', ' ')
export const see = (re, ms = 20000) =>
  until(
    `${re} on the terminal`,
    async () => {
      const s = await screen()
      return re.test(s) ? s : null
    },
    ms
  )
let seq = 0
/** Needs both the drawn end marker and a file the shell wrote. */
export async function run(cmd, ms = 30000) {
  const n = `m${Date.now().toString(36)}${seq++}`
  await type(`${cmd}; echo "$$:$KEEP:$(tty)" > /tmp/${n}; echo done-${n}-$((40+2))`)
  if (process.env.GPU === '1' || process.env.GPU === 'auto') {
    await until('the end of the command', () => fs.existsSync(`/tmp/${n}`), ms, 50)
    await sleep(2000)
  } else {
    await see(new RegExp(`done-${n}-42`), ms)
  }
  return read(`/tmp/${n}`).trim()
}
export async function pick(i) {
  await tabs().nth(i).click()
  await term().waitFor()
  await sleep(500)
}
export const cells = async () => until('a readable terminal', () => dump(p()), 15000, 500)
// `38;5;1` and `31` are the same colour; a repainted image uses the short form.
const plain = (l) => ({
  ...l,
  lines: l.lines.map(([t, st, w]) => [
    t,
    st.replace(/(^\|\d+:|,-?\d+,|\|\d+:)33554432,(\d+)(?=,)/g, (m, p, n) =>
      +n < 16 ? `${p}16777216,${n}` : m
    ),
    w
  ])
})
export const same = (a, b) => {
  a = plain(a)
  b = plain(b)
  const la = a.lines,
    lb = b.lines
  if (a.type !== b.type || a.cols !== b.cols || a.rows !== b.rows) {
    return `shape ${[a.type, a.cols, a.rows]} / ${[b.type, b.cols, b.rows]}`
  }
  if (la.length !== lb.length) {
    return `lines ${la.length} / ${lb.length}`
  }
  for (let i = 0; i < la.length; i++) {
    for (const k of [0, 1, 2]) {
      if (la[i][k] !== lb[i][k]) {
        return `line ${i} ${['text', 'style', 'wrap'][k]}: ${JSON.stringify(la[i][k]).slice(0, 160)} / ${JSON.stringify(lb[i][k]).slice(0, 160)}`
      }
    }
  }
  return a.x !== b.x || a.y !== b.y ? `cursor ${a.x},${a.y} / ${b.x},${b.y}` : ''
}
/** The counter's file; it is empty for a moment while the shell rewrites it. */
export const tick = () => {
  for (let i = 0; i < 2000; i++) {
    const v = +read('/tmp/tick')
    if (v) {
      return v
    }
  }
  return 0
}
export const save = (name, o) => fs.writeFileSync(`${OUT}/${name}.json`, JSON.stringify(o))
/** Ends only this profile's daemon and terminal host. */
export function stopDaemon() {
  const x = daemon()
  for (const p of [...x.list, ...x.hosts]) {
    try {
      process.kill(p.pid, 'SIGTERM')
    } catch {}
  }
  spawnSync('sleep', ['1'])
  const y = daemon()
  for (const p of [...y.list, ...y.hosts]) {
    try {
      process.kill(p.pid, 'SIGKILL')
    } catch {}
  }
  fs.rmSync(`${UD}/terminal-history`, { recursive: true, force: true })
}
/** The first terminal opens by itself; before the project exists it must be added. */
openProject.quick = async () => {
  if (
    !read(`${UD}/orca-data.json`).includes(`${HOME}/proj`) ||
    !(await term()
      .waitFor({ timeout: 20000 })
      .then(
        () => true,
        () => false
      ))
  ) {
    await openProject()
    await term().waitFor({ timeout: 30000 })
  }
}
/** Asks a live Node daemon, through its inspector, whether xterm's fast path is on. */
export async function fastPath(pid) {
  process.kill(pid, 'SIGUSR1')
  const list = await until(
    'inspector',
    async () => (await fetch('http://127.0.0.1:9229/json')).json(),
    5000
  )
  const ws = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.onopen = r
    ws.onerror = () => j(new Error('ws'))
  })
  let id = 0
  const w = new Map()
  ws.onmessage = (m) => {
    const x = JSON.parse(m.data)
    if (w.has(x.id)) {
      w.get(x.id)(x)
      w.delete(x.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((r, j) => {
      w.set(++id, (x) =>
        x.error || x.result?.exceptionDetails
          ? j(
              new Error(
                `${method} ${JSON.stringify(x.error ?? x.result.exceptionDetails).slice(0, 300)}`
              )
            )
          : r(x)
      )
      ws.send(JSON.stringify({ id, method, params }))
    })
  const o = await send('Runtime.evaluate', { expression: 'Object.prototype' }),
    q = await send('Runtime.queryObjects', { prototypeObjectId: o.result.result.objectId })
  const f = await send('Runtime.callFunctionOn', {
    objectId: q.result.objects.objectId,
    returnByValue: true,
    functionDeclaration:
      "function () { const hit = this.filter((x) => { try { return Object.hasOwn(x, 'isFastPathOn') } catch {} }); return { all: this.length, on: hit.map((x) => x.isFastPathOn) } }"
  })
  ws.close()
  const v = f.result.result.value
  must(v.on.length === 1, `cannot tell: ${JSON.stringify(v)}`)
  return v.on[0]
}
