// SCRATCH, CI only: which ends of the terminal service leave Bun's run file behind, and what macOS still knows about them (RULE.txt, ENDS).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  privacyRows,
  promptsSince
} from '../../config/scripts/runtime-verification/macos-launchd-daemon/macos-privacy-states.mjs'
import * as h from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { LAB, UD, HOME, DOMAIN, APP, say, verdict, sh, until, exact, alive } = m
const REPORTS = join(HOME, 'Library/Logs/DiagnosticReports')
const lines = (text) => text.split('\n').filter(Boolean)
const runFiles = () => lines(sh(`ls "${UD}/daemon" | grep '^bun-daemon-run-.*json$'`))
const reports = () => lines(sh(`ls "${REPORTS}" 2>/dev/null`)).filter((n) => n.endsWith('.ips'))
const ledger = (pid) => sh(`cat /private/tmp/*/terminals/${exact(pid)}.json 2>/dev/null`)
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

/** What ending a whole login domain sends, shown with plain scripts under a second user. */
async function domainEnd() {
  say('######## a second user domain is ended as a whole')
  sh('sudo /usr/sbin/sysadminctl -addUser labtwo 2>&1')
  const uid = Number(sh('id -u labtwo'))
  if (!(uid > 500) || uid === process.getuid()) {
    say('  no second user', uid)
    return
  }
  const dir = sh('mktemp -d /private/tmp/lab-domain.XXXXXX')
  sh(`chmod 777 ${dir}`)
  for (const [name, onTerm] of [
    ['polite', 'exit 0'],
    ['deaf', ':']
  ]) {
    const program = `trap 'perl -MTime::HiRes=time -e "print time" > ${dir}/${name}.term; ${onTerm}' TERM; while :; do perl -MTime::HiRes=time -e "print time" > ${dir}/${name}.alive; sleep 0.1; done`
    const plist = join(dir, `${name}.plist`)
    const spec = {
      Label: `lab.${name}`,
      ProgramArguments: ['/bin/bash', '-c', program],
      RunAtLoad: true
    }
    writeFileSync(plist, JSON.stringify(spec))
    execFileSync('/usr/bin/plutil', ['-convert', 'xml1', plist])
    say(
      `  ${name}:`,
      sh(
        `sudo chown root:wheel ${plist}; sudo /bin/launchctl bootstrap user/${uid} ${plist} 2>&1; echo $?`
      )
    )
  }
  await delay(3000)
  say('  alive files:', sh(`ls ${dir}`).replaceAll('\n', ' '))
  const t = Date.now()
  say(
    '  bootout:',
    sh(`sudo /bin/launchctl bootout user/${uid} 2>&1; echo $?`),
    `${Date.now() - t} ms`
  )
  await delay(30_000)
  say(
    '  times:',
    sh(`cd ${dir}; for f in *.term *.alive; do echo "$f $(cat $f)"; done; echo start ${t / 1000}`)
  )
}

/** Orca's signed program as its own launchd job, as the app runs it: no one else's permissions help it. */
async function askAsOrca(name, folder) {
  const script = join(LAB, 'list.cjs')
  const out = join(LAB, `list-${name}.json`)
  const plist = join(LAB, `list-${name}.plist`)
  writeFileSync(
    script,
    `const fs = require('fs'), t = Date.now(); let r
try { const n = fs.readdirSync(process.argv[2]); const f = n.find((x) => /orca.*ips$/i.test(x)); r = { files: n.length, readable: f ? fs.readFileSync(process.argv[2] + '/' + f).length : null } } catch (e) { r = { error: e.code } }
fs.writeFileSync(process.argv[3], JSON.stringify({ ...r, ms: Date.now() - t }))`
  )
  const spec = {
    Label: `orca-lab-list-${name}`,
    ProgramArguments: [m.EXE, script, folder, out],
    EnvironmentVariables: { ELECTRON_RUN_AS_NODE: '1', HOME },
    RunAtLoad: true
  }
  writeFileSync(plist, JSON.stringify(spec))
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', plist])
  const startedAt = new Date(Date.now() - 1_000)
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, plist])
  await until(() => existsSync(out), 20_000)
  await delay(8_000)
  const answer = existsSync(out) ? readFileSync(out, 'utf8') : 'no answer, it waits'
  const since = startedAt.toISOString().slice(0, 19).replace('T', ' ')
  const asked = sh(
    `TZ=UTC /usr/bin/log show --start '${since}+0000' --info --style compact --predicate 'process == "tccd"' 2>/dev/null | grep -i 'com.stablyai.orca' | grep -oE 'kTCCService[A-Za-z]+' | sort | uniq -c`
  ).replaceAll(/\s*\n\s*/g, ', ')
  const prompts = promptsSince(startedAt)
  say('LIST', JSON.stringify({ name, answer, asked, prompts: prompts.slice(0, 600) }))
  sh(`/bin/launchctl bootout ${DOMAIN}/${spec.Label}`)
  return { answer, asked, prompts }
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
for (const name of Object.keys(CASES)) {
  await run('bun', name)
}
await run('bun', 'kill', true)
await run('bun', 'term', true)
for (const name of ['term', 'kill', 'segv', 'abrt', 'memory']) {
  await run('node', name)
}
await m.stopEverything()
const rowsBefore = JSON.stringify(privacyRows())
const own = await askAsOrca('reports', REPORTS)
await askAsOrca('system-reports', '/Library/Logs/DiagnosticReports')
const sameRows = JSON.stringify(privacyRows()) === rowsBefore
const control = await askAsOrca('desktop', join(HOME, 'Desktop'))
verdict(/"files"/.test(own.answer), 'Orca lists the crash report folder', own.answer)
verdict(
  own.asked === '' && own.prompts === '' && sameRows,
  'and macOS decides, asks and records nothing',
  own.asked
)
verdict(
  control.asked !== '' || control.prompts !== '',
  'control: for the Desktop folder macOS does decide',
  control.asked
)
await domainEnd()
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
