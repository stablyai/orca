/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines, eslint/no-useless-escape, unicorn/prefer-array-find -- throwaway lab driver, never merged */
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { chromium } from 'playwright-core'
export const MODE = process.env.MODE
export const FLOOD = MODE.endsWith('-flood')
export const bunMode = MODE.startsWith('bun'),
  daemonMode = MODE.startsWith('bun-daemon')
export const OUT = process.env.OUT,
  HOME = process.env.LABHOME,
  UD = `${HOME}/.config/orca`
// OLDAPP: the published 1.4.323, which installs the first server; the driver changes to APPBIN later.
export const RELEASE = process.env.RELEASE === '1'
let APP = process.env.OLDAPP || process.env.APPBIN
export const newApp = () => (APP = process.env.APPBIN)
export const oldApp = () => (APP = process.env.OLDAPP)
export const extraEnv = process.env.GOODFILE ? { ORCA_BUN_LINUX_SERVER_URL: process.env.GOODFILE, ORCA_BUN_LINUX_SERVER_ARM64_URL: process.env.GOODFILE } : {}
export const VERSION = process.env.VERSION,
  REL = process.env.REL
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const T0 = Date.now()
export const log = (...a) => {
  const l = `${((Date.now() - T0) / 1000).toFixed(1).padStart(7)} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`
  console.log(l)
  fs.appendFileSync(`${OUT}/driver.log`, `${l}\n`)
}
export async function until(what, f, ms = 30000, every = 250) {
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
export function must(c, m) {
  if (!c) {
    throw new Error(m)
  }
}

export const hosts = { h1: '172.30.0.11', h2: '172.30.0.12', hmusl: '172.30.0.21', hglibc: '172.30.0.22', hrocky: '172.30.0.23', hsmall: '172.30.0.24', hfill: '172.30.0.25' }
export const hx = (h, cmd, { user = 'tester', ok = true } = {}) => {
  const r = spawnSync('docker', ['exec', '-u', user, h, 'bash', '-c', cmd], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    timeout: 60000
  })
  if (ok && r.status !== 0) {
    throw new Error(
      `host ${h}: exit ${r.status}: ${cmd.slice(0, 120)}: ${(r.stderr || '').slice(0, 300)}`
    )
  }
  return r.stdout.trim()
}
export const sudo = (...a) => execFileSync('sudo', a, { encoding: 'utf8' })
export function hostUp(h, image = 'uihost', extra = []) {
  spawnSync('docker', ['rm', '-f', h])
  execFileSync('docker', [
    'run',
    '-d',
    '--name',
    h,
    '--hostname',
    h,
    '--init',
    '--privileged',
    '--network',
    'lab',
    '--ip',
    hosts[h],
    ...extra,
    image
  ])
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      h,
      'bash',
      '-c',
      'mkdir -p ~tester/.ssh; cat > ~tester/.ssh/authorized_keys; chown -R tester ~tester/.ssh; chmod 700 ~tester/.ssh'
    ],
    { input: fs.readFileSync(`${HOME}/key.pub`) }
  )
}
export const sshWorks = (h) =>
  spawnSync('ssh', [
    '-i',
    `${HOME}/key`,
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=3',
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'UserKnownHostsFile=/dev/null',
    `tester@${hosts[h]}`,
    'true'
  ]).status === 0
export const drop = (h, on) => {
  for (const [c, f] of [
    ['OUTPUT', '-d'],
    ['INPUT', '-s']
  ]) {
    sudo('iptables', on ? '-I' : '-D', c, f, hosts[h], '-j', 'DROP')
  }
}
/** What really runs on the host, read from /proc and not from the app. */
export function hostState(h) {
  const raw = hx(
    h,
    `for p in $(ls /proc | grep -E '^[0-9]+$'); do e=$(readlink /proc/$p/exe 2>/dev/null) || continue; [ -n "$e" ] || continue; printf '%s\\t%s\\t%s\\t%s\\n' "$p" "$e" "$(awk '/^Pss:/{print $2}' /proc/$p/smaps_rollup 2>/dev/null)" "$(tr '\\0' ' ' < /proc/$p/cmdline | cut -c1-1500)"; done`,
    { ok: false }
  )
  fs.writeFileSync(`${OUT}/procs-${h}.txt`, raw)
  const procs = raw
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [pid, exe, kb, cmd] = l.split('\t')
      return { pid: +pid, exe, kb: +kb, cmd }
    })
    .filter((p) => /\.orca|orcad|daemon-entry|orca-/.test(p.exe + p.cmd))
  const kind = (p) =>
    p
      ? /\/orcad( \(deleted\))?$/.test(p.exe)
        ? 'bun'
        : /node/.test(p.exe)
          ? 'node'
          : p.exe
      : 'none'
  const shell = (p) => /\/(ba|da)?sh$/.test(p.exe)
  const servers = procs.filter((p) => !shell(p) && / --bind /.test(`${p.cmd} `)),
    daemons = procs.filter((p) => !shell(p) && /daemon-entry/.test(p.cmd)),
    [server] = servers,
    [daemon] = daemons
  return {
    servers: servers.map((p) => [p.pid, kind(p)]),
    daemons: daemons.map((p) => [p.pid, kind(p)]),
    server: kind(server),
    serverPid: server?.pid,
    serverMb: Math.round((server?.kb ?? 0) / 1024),
    daemon: kind(daemon),
    daemonPid: daemon?.pid,
    daemonMb: Math.round((daemon?.kb ?? 0) / 1024),
    procs
  }
}
export const slots = (h) =>
  hx(
    h,
    `cd ~/.orca-remote 2>/dev/null && for s in orcad-*/; do [ -d "$s" ] && echo "$s $([ -x "$s/orcad" ] && echo bun || echo node)"; done; ls ~/.orca-remote 2>/dev/null | tr '\\n' ' '`,
    { ok: false }
  )

const PUBLIC = {
  'macos-daemon': { killSwitch: true, rolloutPercent: 0 },
  'macos-daemon-v4': { rolloutPercent: 0 },
  'macos-daemon-v5': { rolloutPercent: 0 },
  'macos-daemon-v5-x64': { rolloutPercent: 0 },
  'macos-computer-sidecar': { rolloutPercent: 0 },
  'terminal-daemon': { killSwitch: true, rolloutPercent: 0 }
}
/** The app reads these cached files at start; the live address is blocked on this runner. */
export function policy(helpers, revision = 9000) {
  fs.mkdirSync(UD, { recursive: true })
  for (const c of ['next', 'stable']) {
    fs.writeFileSync(
      `${UD}/bun-aot-staged-helpers-policy-${c}.json`,
      JSON.stringify({ revision, helpers: { ...PUBLIC, ...helpers } })
    )
    if (RELEASE) {
      fs.writeFileSync(
        `${UD}/bun-aot-policy-v2-${c}.json`,
        JSON.stringify({
          revision,
          rolloutPercent: 0,
          platforms: { darwin: 100, 'darwin-pre-14.6': 100, linux: 100, win32: 100 }
        })
      )
    }
  }
}
export const downloads = []
export async function serveRelease() {
  const s = http.createServer((q, r) => {
    const f = path.join(REL, path.basename(q.url))
    downloads.push(q.url)
    // A line that breaks off in the middle, every time.
    if (/\/cut\./.test(q.url) && !q.url.endsWith('.sha256')) {
      const whole = fs.readFileSync(path.join(REL, 'good.tar.zst'))
      r.setHeader('content-length', whole.length)
      return void r.write(whole.subarray(0, whole.length >> 1), () => setTimeout(() => r.destroy(), 200))
    }
    if (!fs.existsSync(f)) {
      r.statusCode = 404
      return r.end()
    }
    r.setHeader('content-length', fs.statSync(f).size)
    fs.createReadStream(f).pipe(r)
  })
  await new Promise((ok) => s.listen(18080, '127.0.0.1', ok))
  return s
}
export const app = { page: null, browser: null, child: null, launches: 0, console: [] }
const errs = `${OUT}/console-errors.txt`
const appEnv = () => ({
  HOME,
  PATH: '/usr/local/bin:/usr/bin:/bin',
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/bash',
  USER: process.env.USER,
  DISPLAY: process.env.DISPLAY,
  XDG_RUNTIME_DIR: `${HOME}/run`,
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
  ...extraEnv
})
export async function start() {
  const n = ++app.launches
  fs.rmSync(`${UD}/DevToolsActivePort`, { force: true })
  const fd = fs.openSync(`${OUT}/app-${n}.log`, 'w'),
    t = Date.now()
  app.child = spawn(
    APP,
    [
      '--ozone-platform=x11',
      ...(process.env.FRAMES === 'on'
        ? [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist'
          ]
        : ['--disable-gpu', '--disable-gpu-compositing', '--in-process-gpu']),
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      '--password-store=basic'
    ],
    {
      detached: true,
      stdio: ['ignore', fd, fd],
      cwd: HOME,
      env: appEnv()
    }
  )
  app.child.on('exit', (c, s) => log(`app ${n} exited`, c, s))
  await attach()
  log(`app started in ${Date.now() - t} ms`)
}
export async function attach() {
  const port = await until(
    'devtools port',
    () =>
      fs.existsSync(`${UD}/DevToolsActivePort`) &&
      fs.readFileSync(`${UD}/DevToolsActivePort`, 'utf8').split('\n')[0],
    60000
  )
  app.browser = await until(
    'CDP',
    () => chromium.connectOverCDP(`http://127.0.0.1:${port}`),
    30000,
    1000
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
        )
          return p
      }
    },
    60000,
    500
  )
  app.page.setDefaultTimeout(15000)
  // The app starts with ORCA_BACKGROUND_LAUNCH=1. A second launch is how a user opens such an app; it only
  // shows on the runner's private virtual display, and without it the page paints once a second.
  const { ORCA_BACKGROUND_LAUNCH: _hidden, ...userEnv } = appEnv()
  const opened = spawnSync(
    APP,
    ['--ozone-platform=x11', '--disable-gpu', '--password-store=basic'],
    { env: userEnv, cwd: HOME, encoding: 'utf8', timeout: 20000 }
  )
  await sleep(1500)
  log(
    'opened for the user',
    opened.status,
    'frames a second',
    await app.page.evaluate(async () => {
      let c = 0,
        on = true
      const f = () => {
        c++
        if (on) requestAnimationFrame(f)
      }
      requestAnimationFrame(f)
      await new Promise((r) => setTimeout(r, 1000))
      on = false
      return c
    })
  )
  await app.page
    .setViewportSize({ width: 1600, height: 1000 })
    .catch((e) => log('viewport', e.message.slice(0, 200)))
  log(
    'window',
    await app.page.evaluate(() => [
      innerWidth,
      innerHeight,
      document.visibilityState,
      document.hasFocus()
    ])
  )
  app.page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') {
      fs.appendFileSync(errs, `[${app.launches}] ${m.type()} ${m.text().slice(0, 500)}\n`)
    }
  })
  app.page.on('pageerror', (e) =>
    fs.appendFileSync(errs, `[${app.launches}] PAGEERROR ${String(e.stack ?? e).slice(0, 800)}\n`)
  )
}
/** Closes the window the way a user does, and proves the whole app went away. */
export async function quit() {
  const t = Date.now(),
    gone = () => app.child.exitCode !== null || app.child.signalCode !== null
  process.kill(app.child.pid, 'SIGTERM')
  await until('app exit', gone, 12000).catch(async () => {
    log('the app has not quit after 12 s')
    await shot(`quit-waits-${app.launches}`)
    const b = app.page
      .getByRole('button', { name: /^(Don't Save|Quit|Quit anyway|Close|Stop)/i })
      .first()
    log(
      'asks',
      await app.page
        .locator('[role=dialog]:visible, [role=alertdialog]:visible')
        .allInnerTexts()
        .catch((e) => e.message.slice(0, 80))
    )
    await b.click({ timeout: 3000 }).catch(() => {})
    await until('app exit', gone, 45000)
  })
  log(`app quit in ${Date.now() - t} ms`)
  void app.browser.close().catch(() => {})
  await sleep(1500)
}
export const api = (expr, arg) =>
  app.page.evaluate(`(async (arg) => (${expr}))(${JSON.stringify(arg ?? null)})`)
export async function rpc(sel, method, params = {}, timeoutMs = 30000) {
  const r = await app.page.evaluate((a) => window.api.runtimeEnvironments.call(a), {
    selector: sel,
    method,
    params,
    timeoutMs
  })
  if (!r.ok) {
    throw new Error(`${method}: ${r.error?.code} ${r.error?.message}`)
  }
  return r.result
}

export const results = []
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
export async function shot(name) {
  if (!app.page) {
    return
  }
  // An idle page paints nothing, and the capture waits for a frame.
  const nudge = setInterval(
    () =>
      app.page
        .evaluate(() => {
          document.body.style.opacity = document.body.style.opacity === '0.999' ? '1' : '0.999'
        })
        .catch(() => {}),
    150
  )
  try {
    const c = await app.page.context().newCDPSession(app.page)
    const { data } = await Promise.race([
      c.send('Page.captureScreenshot', { format: 'png' }),
      sleep(8000).then(() => {
        throw new Error('took over 8 s')
      })
    ])
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, 'base64'))
    await c.detach()
  } catch (e) {
    log('no screenshot', e.message.slice(0, 100))
  }
  clearInterval(nudge)
  await app.page
    .evaluate(() => {
      document.body.style.opacity = ''
    })
    .catch(() => {})
  fs.writeFileSync(
    `${OUT}/${name}.aria.txt`,
    (await app.page
      .locator('body')
      .ariaSnapshot({ timeout: 5000 })
      .catch(() => '')) ?? ''
  )
}
let seenPiles = ''
export const skip = { on: false }
export async function step(name, f, { fatal = false } = {}) {
  if (skip.on) {
    return
  }
  if (only && !only.test(name) && !fatal) {
    return
  }
  const t = Date.now(),
    r = { step: name, ok: false, notes: {} }
  log(`--- ${name}`)
  try {
    await f(r.notes)
    r.ok = true
  } catch (e) {
    r.error = String(e.message ?? e)
      .replace(/class=\"[^\"]*\"/g, '')
      .slice(0, 1500)
  }
  r.ms = Date.now() - t
  const piles = spawnSync(
    'docker',
    [
      'exec',
      'h1',
      'bash',
      '-c',
      "find /home /root /tmp -name '*.pile' -printf '%TT %s %p\\n' 2>/dev/null"
    ],
    { encoding: 'utf8' }
  ).stdout
  if (piles && piles !== seenPiles) {
    seenPiles = piles
    r.piles = piles.trim().split('\n')
    fs.mkdirSync(`${OUT}/piles`, { recursive: true })
    for (const l of r.piles) {
      const f = l.split(' ').at(-1)
      spawnSync('docker', ['cp', `h1:${f}`, `${OUT}/piles/`])
    }
    log('CACHE FILES', r.piles)
  }
  results.push(r)
  log(r.ok ? 'PASS' : 'FAIL', name, `${r.ms} ms`, r.notes, r.error ?? '')
  await shot(
    `${String(results.length).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 50)}${r.ok ? '' : '-FAIL'}`
  )
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ mode: MODE, results }, null, 1))
  if (!r.ok && fatal) {
    log('stopping: later steps need this one')
    process.exitCode = 2
    throw new Error('fatal step failed')
  }
  if (!r.ok) {
    for (let i = 0; i < 2; i++) await app.page?.keyboard.press('Escape').catch(() => {})
  }
}
