// SCRATCH, CI only: which ends of the terminal service leave Bun's run file behind, and what macOS still knows about them (RULE.txt, ENDS).
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as h from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { LAB, UD, HOME, DOMAIN, APP, say, verdict, sh, until, exact, alive } = m
const REPORTS = join(HOME, 'Library/Logs/DiagnosticReports')
const lines = (text) => text.split('\n').filter(Boolean)
const runFiles = () => lines(sh(`ls "${UD}/daemon" | grep '^bun-daemon-run-.*json$'`))
const reports = () => lines(sh(`ls "${REPORTS}" 2>/dev/null`)).filter((n) => n.endsWith('.ips'))
const ledger = (pid) => sh(`cat /private/tmp/{.,}*/terminals/${exact(pid)}.json 2>/dev/null`)
const appLog = () => readFileSync(join(LAB, 'app-log.txt'), 'utf8')
const job = (label) =>
  sh(
    `/bin/launchctl print ${DOMAIN}/${label} 2>&1 | grep -iE 'could not find|^.state =|runs =|exit|signal|reason|jetsam|timeout' `
  ).replaceAll(/\s*\n\s*/g, '; ')
const kill = (signal) => (d) => process.kill(exact(d.pid), signal)
const bootout = (d) => {
  const t = Date.now()
  sh(`/bin/launchctl bootout ${DOMAIN}/${d.launchd}`)
  say(`  bootout returned after ${Date.now() - t} ms`)
}

/** Only the fields a fixed list could be made from. */
function readReport(name) {
  try {
    const text = readFileSync(join(REPORTS, name), 'utf8')
    const body = JSON.parse(text.slice(text.indexOf('\n')))
    const { pid, procName, captureTime, procLaunch, exception, termination } = body
    return JSON.stringify({ name, pid, procName, captureTime, procLaunch, exception, termination })
  } catch (error) {
    return `${name}: ${error.message}`
  }
}

/** macOS kills a program over its memory limit itself, which is the closest to real memory pressure a CI Mac allows. */
function overMemoryLimit(d) {
  const source = join(LAB, 'limit.c')
  writeFileSync(
    source,
    '#include <stdio.h>\n#include <stdlib.h>\n#include <errno.h>\n#include <stdint.h>\nint memorystatus_control(uint32_t, int32_t, uint32_t, void *, size_t);\nint main(int c, char **v) { int r = memorystatus_control(6, atoi(v[1]), 5, 0, 0); printf("%d errno %d\\n", r, r ? errno : 0); }\n'
  )
  say(
    '  ',
    sh(`/usr/bin/cc -o "${LAB}/limit" "${source}" 2>&1; sudo "${LAB}/limit" ${exact(d.pid)} 2>&1`)
  )
}

const CASES = {
  term: kill('SIGTERM'),
  kill: kill('SIGKILL'),
  hup: kill('SIGHUP'),
  int: kill('SIGINT'),
  quit: kill('SIGQUIT'),
  segv: kill('SIGSEGV'),
  abrt: kill('SIGABRT'),
  trap: kill('SIGTRAP'),
  bootout,
  'bootout-hung': (d) => {
    kill('SIGSTOP')(d)
    bootout(d)
  },
  memory: overMemoryLimit,
  pressure: () => sh('sudo /usr/bin/memory_pressure -S -l critical -s 20 2>&1 | tail -2'),
  sleep: async (d) => {
    kill('SIGSTOP')(d)
    await delay(90_000)
    kill('SIGCONT')(d)
  }
}
const SURVIVES = ['pressure', 'sleep']

async function row(runtime, name, appOpen = false) {
  const tag = `${runtime} ${name}${appOpen ? ' app-open' : ''}`
  say(`######## ${tag}`)
  const d = await h.serveOn(runtime, ['a'])
  if (!d.launchd) {
    verdict(false, `${tag}: launchd owns the service`, JSON.stringify(d))
    return
  }
  if (!appOpen) {
    await m.quit()
  }
  const before = new Set(reports())
  const from = appLog().length
  say(`  before: run files ${runFiles().length}; ${job(d.launchd)}; ledger ${ledger(d.pid)}`)
  const t = Date.now()
  await CASES[name](d)
  await until(() => !alive(d.pid), SURVIVES.includes(name) ? 5_000 : 45_000, 100)
  const ms = Date.now() - t
  const left = runFiles().length
  const row = { tag, ended: !alive(d.pid), ms, left, job: job(d.launchd), ledger: ledger(d.pid) }
  const report = await until(
    () => reports().find((n) => !before.has(n) && /orca/i.test(n)),
    row.ended ? 30_000 : 1_000,
    250
  )
  row.report = report ? `${Date.now() - t} ms ${readReport(report)}` : 'none'
  row.otherReports = reports().filter((n) => !before.has(n)).length
  if (!appOpen) {
    await m.open()
  }
  const next = await m.only(undefined, 120_000)
  await delay(3000)
  const log = appLog().slice(from)
  row.counted = /Bun terminal daemon crashed/.test(log)
  row.marker = h.markers()
  row.next = next.runtime
  row.samePid = next.pid === d.pid
  row.filesAfter = runFiles().length
  say('ROW', JSON.stringify(row))
  return row
}

say(
  sh('sw_vers -productVersion'),
  sh('uname -m'),
  'boot id',
  sh('/usr/sbin/sysctl -n kern.bootsessionuuid').length
)
h.installBefore()
const rows = []
const run = async (...args) => {
  try {
    rows.push(await row(...args))
  } catch (error) {
    verdict(false, `${args.join(' ')}: the row runs`, error.stack)
  }
}
const few = (process.env.HANG_EXTRA ?? '0') !== '0' && process.env.HANG_EXTRA.split(',')
for (const name of few || Object.keys(CASES)) {
  await run('bun', name)
}
if (!few) {
  await run('bun', 'kill', true)
  await run('bun', 'term', true)
  for (const name of ['term', 'kill', 'segv', 'abrt', 'memory']) {
    await run('node', name)
  }
}
await m.stopEverything()
const by = (tag) => rows.find((r) => r?.tag === tag)
verdict(by('bun term')?.left === 0, 'control: an asked-for stop leaves no run file')
verdict(
  by('bun kill')?.left === 1 && by('bun kill')?.counted,
  'control: a kill leaves it and is counted'
)
say(
  'bundle',
  spawnSync('/usr/bin/defaults', ['read', `${APP}/Contents/Info`, 'CFBundleShortVersionString'], {
    encoding: 'utf8'
  }).stdout.trim()
)
process.exit(m.failures() ? 1 : 0)
