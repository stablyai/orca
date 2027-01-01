// SCRATCH, CI only: RULE.txt SLOWSTART HOURLY. Missed Bun starts in the published, signed app.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as h from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { LAB, UD, DOMAIN, say, verdict, sh, until, exact, alive } = m
const { NEW } = process.env
const FREEZER = join(LAB, 'freeze')
const failures = join(UD, 'runtime/bun-aot-failures')
const mark = join(failures, `${NEW}.${m.mine}-unproven`)
const off = join(failures, `${NEW}.${m.mine}.marker`)
const appLog = join(LAB, 'app-log.txt')
const log = () => (existsSync(appLog) ? readFileSync(appLog, 'utf8') : '')
const MISSED = 'macOS Bun terminal host failed reason=deadline; using Node'
const missesSince = (from) => log().slice(from).split(MISSED).length - 1
const copyOf = () => join(m.ready()[0] ?? 'none', '..')
const bunFile = () =>
  realpathSync(join(copyOf(), 'app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents'))
/** Changes if the copy was deleted and fetched again. */
const copyId = () => {
  const { ino, mtimeMs } = statSync(bunFile())
  return `${ino}-${mtimeMs}-${statSync(m.ready()[0]).mtimeMs}`
}
const list = () => (existsSync(failures) ? readdirSync(failures).join(' ') : '')

async function armFreezer() {
  let output = ''
  const watcher = spawn(FREEZER, [bunFile()], { stdio: ['ignore', 'pipe', 'inherit'] })
  watcher.stdout.on('data', (chunk) => (output += String(chunk)))
  if (!(await until(() => output.includes('ready'), 10_000, 20))) {
    throw new Error('SCRIPT FAULT: the freezer did not start')
  }
  return { line: () => /frozen .*/.exec(output)?.[0], end: () => watcher.kill('SIGKILL') }
}

/** Quits the app and asks its service to stop, so the next app start has to start a new one. */
async function closeAll() {
  await m.quit()
  for (const d of m.daemons()) {
    process.kill(exact(d.pid), 'SIGTERM')
    if (!(await until(() => !alive(d.pid), 20_000, 50))) {
      throw new Error(`SCRIPT FAULT: service ${d.pid} did not stop`)
    }
  }
  m.forget()
}

/** One app start. The service it gets is the expected one, under launchd, serves a terminal, and is alone. */
async function appStart(tag, runtime, freeze = false) {
  say(`######## ${tag}`)
  await closeAll()
  const from = log().length
  const freezer = freeze ? await armFreezer() : null
  const t = Date.now()
  await m.open()
  await m.term('t')
  say(`  a terminal answered ${Date.now() - t} ms after the app was opened`)
  const d = await h.on(runtime, tag)
  await m.identity(d, tag)
  if (freezer) {
    freezer.end()
    if (!freezer.line()) {
      throw new Error('SCRIPT FAULT: Bun was not stopped, so the start says nothing')
    }
    say(`  ${freezer.line()} ms after its start`)
  }
  verdict(
    missesSince(from) === (freeze ? 1 : 0),
    `${tag}: the log has ${freeze ? 'one missed start' : 'no missed start'}`,
    missesSince(from)
  )
  if (runtime === 'node') {
    const left = sh(
      `/bin/ps axww -o pid=,stat=,args= | grep -F "${UD}/daemon-host" | grep -e '--orca-internal-child' | grep -v grep`
    )
    verdict(left === '', `${tag}: no Bun process is left`, left)
  }
  const primary = d.launchd.replace(/\.primary-ho$/, '')
  for (const label of [primary, `${primary}.primary-ho`]) {
    const job = sh(`/bin/launchctl print ${DOMAIN}/${label} 2>/dev/null`)
    const isBun = job.includes('--orca-internal-child')
    verdict(
      isBun === (runtime === 'bun' && label === d.launchd),
      `${tag}: ${label.slice(-14)} holds ${isBun ? 'the Bun job' : 'no Bun job'}`
    )
  }
  say(`  failures folder: ${list() || 'empty'}`)
}
const files = async (tag, hasMark, hasOff) => {
  await until(() => existsSync(mark) === hasMark && existsSync(off) === hasOff, 10_000)
  verdict(
    existsSync(mark) === hasMark,
    `${tag}: the mark is ${hasMark ? 'there' : 'not there'}`,
    list()
  )
  verdict(
    existsSync(off) === hasOff,
    `${tag}: Bun is ${hasOff ? 'off' : 'not off'} for this version`,
    list()
  )
}

async function run() {
  sh(`/usr/bin/cc -O2 -o "${FREEZER}" lab/macd/freeze.c`)
  if (!existsSync(FREEZER)) {
    throw new Error('SCRIPT FAULT: the freezer was not built')
  }
  h.installNew(NEW)
  say(sh('sw_vers -productVersion'), process.arch, NEW, m.mine)
  m.forget()
  await m.profile()
  m.policy(1000, false)
  await m.open()
  m.cli(['repo', 'add', '--path', m.WORK, '--json'])
  await m.term('first')
  if (!(await m.download())) {
    throw new Error('UNANSWERED: no Bun copy')
  }
  const id = copyId()
  const kept = (tag) =>
    verdict(
      m.ready().length === 1 && copyId() === id,
      `${tag}: the same Bun copy is there, not a new one`
    )

  await appStart('clean', 'bun')
  await files('clean', false, false)
  await appStart('first miss', 'node', true)
  await files('first miss', true, false)
  kept('first miss')
  await appStart('good start', 'bun')
  await files('good start', false, false)
  kept('good start')
  await appStart('miss again', 'node', true)
  await files('miss again', true, false)
  await appStart('second in a row', 'node', true)
  await files('second in a row', true, true)
  say('  marker:', existsSync(off) ? readFileSync(off, 'utf8').slice(0, 200) : 'none')
  await appStart('after it', 'node')
  await files('after it', true, true)
}
try {
  await run()
} catch (error) {
  verdict(false, 'UNANSWERED, the run stopped here', error.stack)
}
if (existsSync(join(UD, 'logs'))) {
  cpSync(join(UD, 'logs'), join(LAB, 'logs-slow'), { recursive: true })
}
await m.stopEverything()
process.exit(m.failures() ? 1 : 0)
