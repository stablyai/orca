// SCRATCH, CI only: RULE.txt ENDS BUILD. What the built app says about the last terminal service, and the time to a usable terminal.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as h from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { LAB, UD, APP, DOMAIN, WORK, say, verdict, sh, until, exact, alive, file, got } = m
const NEW = process.env.NEW
const BASE = process.env.OLD
const ROUNDS = 6
const log = () => readFileSync(join(LAB, 'app-log.txt'), 'utf8')
const said = (from) =>
  log()
    .slice(from)
    .match(/The last macOS terminal service ended .*/g) ?? []
const runFiles = () => sh(`ls "${UD}/daemon" | grep -c '^bun-daemon-run-.*json$'`)
const record = () => JSON.parse(readFileSync(h.daemonFile(`daemon-v${h.PROTOCOL}.pid`), 'utf8'))
const job = (d) => sh(`/bin/launchctl print ${DOMAIN}/${d.launchd} 2>&1`)
const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]

async function end(d, how) {
  if (how === 'bootout') {
    sh(`/bin/launchctl bootout ${DOMAIN}/${d.launchd}`)
  } else {
    process.kill(exact(d.pid), how)
  }
  verdict(await until(() => !alive(d.pid), 20_000, 50), `the service is gone after ${how}`, d.pid)
}

/** Opens the app, lets its service settle and returns what it said. */
async function openAndListen() {
  const from = log().length
  await m.open()
  const d = await m.only(undefined, 120_000)
  await delay(6000)
  return { d, lines: said(from) }
}

const isLine = (line, found, end) => line.trim().endsWith(`found=${found} ${end}`)

async function fresh(runtime, tag) {
  const from = log().length
  const d = await h.serveOn(runtime, ['a'])
  verdict(
    said(from).length === 0,
    `${tag}: first start and Restart terminals say nothing`,
    said(from)
  )
  verdict(d.launchd, `${tag}: launchd owns the service`, JSON.stringify(d))
  return d
}

async function closedCase(runtime, how, expected) {
  const tag = `${runtime} ${how}, app closed`
  say(`######## ${tag}`)
  const d = await fresh(runtime, tag)
  await m.quit()
  const { launchNonce } = record()
  await end(d, how)
  const print = job(d)
  const left = runFiles()
  if (how !== 'bootout') {
    const shown = new RegExp(`^\\t\\t--launch-nonce\\n\\t\\t${launchNonce}$`, 'm').test(print)
    verdict(shown, `${tag}: the stopped job still prints this service's launch nonce`)
    say(
      '  ',
      print
        .split('\n')
        .filter((l) => /^\t(state|last|runs)/.test(l))
        .join(';')
    )
  }
  const next = await openAndListen()
  const right = expected
    ? next.lines.length === 1 && isLine(next.lines[0], 'next_start', expected)
    : next.lines.length === 0
  verdict(
    right,
    `${tag}: says ${expected ? `once "${expected}"` : 'nothing'}`,
    `${next.lines.join(' | ')}; run files left ${left}; next ${next.d.runtime}`
  )
  await m.quit()
  const again = await openAndListen()
  verdict(again.lines.length === 0, `${tag}: nothing at the start after that`, again.lines)
  verdict(
    again.d.pid === next.d.pid,
    `${tag}: quit and reopen keeps the service`,
    `${next.d.pid} ${again.d.pid}`
  )
}

async function openCase(runtime) {
  const tag = `${runtime} SIGKILL, app open`
  say(`######## ${tag}`)
  const d = await fresh(runtime, tag)
  const from = log().length
  await end(d, 'SIGKILL')
  const next = await until(() => m.daemons().find((x) => x.pid !== d.pid), 60_000)
  await delay(8000)
  const lines = said(from)
  verdict(
    lines.length === 1 && isLine(lines[0], 'live', 'job=stopped code=none signal=SIGKILL'),
    `${tag}: says once found=live with the signal`,
    `${lines.join(' | ')}; next ${next?.runtime}`
  )
  await m.quit()
  const after = await openAndListen()
  verdict(after.lines.length === 0, `${tag}: nothing at the next start`, after.lines)
}

/** From launching the app, its old service stopped cleanly, to a line that ran in a new terminal. */
async function timeStart() {
  const [d] = m.daemons()
  await m.quit()
  await end(d, 'SIGTERM')
  rmSync(file('timed'), { force: true })
  sh(`/bin/launchctl bootout ${DOMAIN}/orca-lab-app 2>/dev/null; sleep 1`)
  const from = Date.now()
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, join(LAB, 'app.plist')])
  let handle
  while (!got('timed') && Date.now() - from < 90_000) {
    handle ??= m.cli(['terminal', 'create', '--worktree', `path:${WORK}`, '--json'], 20_000).result
      ?.terminal?.handle
    if (handle) {
      m.cli([
        'terminal',
        'send',
        '--terminal',
        handle,
        '--text',
        `echo $$ > ${file('timed')}`,
        '--enter',
        '--json'
      ])
      await until(() => got('timed'), 1000, 20)
    }
  }
  return got('timed') ? Date.now() - from : null
}

async function timing(runtime, version) {
  say(`######## time to a usable terminal, ${runtime}, ${version}`)
  h.installNew(version)
  await h.serveOn(runtime, ['a'])
  const list = []
  for (let i = 0; i < ROUNDS; i++) {
    list.push(await timeStart())
    await m.only(runtime)
  }
  const d = m.daemons()
  say('TIME', JSON.stringify({ runtime, version, list, services: d.map((x) => x.runtime) }))
  await m.quit()
  return list
}

const attempt = async (name, f) => {
  try {
    return await f()
  } catch (error) {
    verdict(false, `${name}: the row runs`, error.stack)
  }
}
say(sh('sw_vers -productVersion'), process.arch, NEW, 'against', BASE)
h.installNew(NEW)
const KILLED = 'job=stopped code=none signal=SIGKILL'
for (const runtime of ['bun', 'node']) {
  await attempt(`${runtime} kill`, () => closedCase(runtime, 'SIGKILL', KILLED))
  await attempt(`${runtime} kill open`, () => openCase(runtime))
  await attempt(`${runtime} term`, () => closedCase(runtime, 'SIGTERM', null))
  await attempt(`${runtime} bootout`, () => closedCase(runtime, 'bootout', null))
}
for (const runtime of ['bun', 'node']) {
  const all = { [NEW]: [], [BASE]: [] }
  for (const version of [BASE, NEW, NEW, BASE]) {
    all[version].push(...((await attempt(`time ${runtime}`, () => timing(runtime, version))) ?? []))
  }
  for (const version of [BASE, NEW]) {
    const list = all[version].filter(Boolean)
    say(
      'TIME',
      runtime,
      version,
      `n ${list.length} of ${all[version].length} median ${median(list)} ms`,
      list.join(' ')
    )
  }
}
await m.stopEverything()
say(
  'app',
  spawnSync('/usr/bin/defaults', ['read', `${APP}/Contents/Info`, 'CFBundleShortVersionString'], {
    encoding: 'utf8'
  }).stdout.trim()
)
process.exit(m.failures() ? 1 : 0)
