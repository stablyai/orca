// SCRATCH, CI only: RULE.txt ENDS HOURLY. What a published app says about the end of a Bun service that it started itself.
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as h from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { LAB, UD, DOMAIN, say, verdict, sh, until, exact, alive, terms } = m
const { NEW } = process.env
const ROUNDS = 2
const KILLED = 'job=stopped code=none signal=SIGKILL'
const appLog = join(LAB, 'app-log.txt')
const log = () => (existsSync(appLog) ? readFileSync(appLog, 'utf8') : '')
const said = (from) =>
  log()
    .slice(from)
    .match(/The last macOS terminal service ended .*/g) ?? []
const record = () => JSON.parse(readFileSync(h.daemonFile(`daemon-v${h.PROTOCOL}.pid`), 'utf8'))
const runFiles = () => sh(`ls "${UD}/daemon" | grep -c '^bun-daemon-run-.*json$'`)

async function end(d, how) {
  if (how === 'bootout') {
    sh(`/bin/launchctl bootout ${DOMAIN}/${d.launchd}`)
  } else {
    process.kill(exact(d.pid), how)
  }
  verdict(await until(() => !alive(d.pid), 20_000, 50), `the service is gone after ${how}`, d.pid)
}

async function openAndListen() {
  const from = log().length
  await m.open()
  const d = await m.only(undefined, 120_000)
  await delay(8000)
  return { d, lines: said(from) }
}

function saysOnce(tag, lines, found, next) {
  verdict(
    lines.length === 1 && lines[0].trim().endsWith(`found=${found} ${KILLED}`),
    `${tag}: says once found=${found} ${KILLED}`,
    `${lines.join(' | ') || 'nothing'}; next service ${next?.runtime}`
  )
}
function saysNothing(tag, lines) {
  verdict(lines.length === 0, `${tag}: says nothing`, lines.join(' | '))
}

/** A new profile; the app fetches its own helper and starts the service on Bun, with a live terminal. */
async function start(tag) {
  say(`######## ${tag}`)
  const from = log().length
  const d = await h.serveOn('bun', ['a'])
  if (d.runtime !== 'bun' || !d.launchd) {
    throw new Error(`UNANSWERED: no Bun service under launchd: ${JSON.stringify(d)}`)
  }
  saysNothing(`${tag}: first start and Restart terminals`, said(from))
  return d
}

async function keptAlive(tag) {
  const d = await start(tag)
  const shell = terms.a.pid
  await m.quit()
  const next = await openAndListen()
  verdict(
    next.d.pid === d.pid && next.d.runtime === 'bun' && alive(shell),
    `${tag}: same Bun service, same shell`,
    `${d.pid} ${next.d.pid}, shell ${shell} ${alive(shell)}`
  )
  saysNothing(`${tag}: reopen with a live terminal`, next.lines)
}

async function endedOpen(tag) {
  const d = await start(tag)
  const from = log().length
  await end(d, 'SIGKILL')
  const next = await until(() => m.daemons().find((x) => x.pid !== d.pid), 60_000)
  await delay(8000)
  saysOnce(tag, said(from), 'live', next)
  await m.quit()
  saysNothing(`${tag}: the next start`, (await openAndListen()).lines)
}

async function endedClosed(tag, how) {
  const d = await start(tag)
  await m.quit()
  const { launchNonce } = record()
  await end(d, how)
  if (how !== 'bootout') {
    const print = sh(`/bin/launchctl print ${DOMAIN}/${d.launchd} 2>&1`)
    verdict(
      new RegExp(`^\\t\\t--launch-nonce\\n\\t\\t${launchNonce}$`, 'm').test(print),
      `${tag}: the stopped job still prints this service's launch nonce`
    )
  }
  say('  run files left:', runFiles())
  const next = await openAndListen()
  if (how === 'SIGKILL') {
    saysOnce(tag, next.lines, 'next_start', next.d)
  } else {
    saysNothing(tag, next.lines)
  }
  await m.quit()
  saysNothing(`${tag}: the start after that`, (await openAndListen()).lines)
}

const CASES = [
  ['left alive', keptAlive],
  ['SIGKILL, app open', endedOpen],
  ['SIGKILL, app closed', (tag) => endedClosed(tag, 'SIGKILL')],
  ['SIGTERM, app closed', (tag) => endedClosed(tag, 'SIGTERM')],
  ['bootout, app closed', (tag) => endedClosed(tag, 'bootout')]
]
h.installNew(NEW)
say(sh('sw_vers -productVersion'), process.arch, NEW)
for (let round = 0; round < ROUNDS; round++) {
  for (const [name, run] of CASES) {
    const tag = `${name} ${round}`
    try {
      await run(tag)
    } catch (error) {
      verdict(false, `${tag}: UNANSWERED, the row didn't run`, error.stack)
    }
    const logs = join(LAB, `logs-${tag.replaceAll(/\W+/g, '-')}`)
    rmSync(logs, { recursive: true, force: true })
    if (existsSync(join(UD, 'logs'))) {
      cpSync(join(UD, 'logs'), logs, { recursive: true })
    }
  }
}
await m.stopEverything()
process.exit(m.failures() ? 1 : 0)
