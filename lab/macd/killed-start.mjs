// SCRATCH, CI only: KILLED START in RULE.txt. Runs the PR's own launchd proof case with the fix, then with only the fix's lines taken out.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
if (process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('CI only')
}
const temp = process.env.RUNNER_TEMP
const out = (name) => join(temp, `killed-start-${name}`)
let red = 0
const say = (line) => {
  console.log(line)
  appendFileSync(out('results.txt'), `${line}\n`)
}
const judge = (ok, name) => {
  red += ok ? 0 : 1
  say(`${ok ? 'PASS' : 'FAIL'} ${name}`)
}
const product = 'src/main/daemon/executable-host/macos/macos-daemon-launchd.ts'
const fix = `    if (isBun && reason === 'deadline') {
      // Killed above, so its record would count as a crash; one that exited by itself keeps it.
      await removeBunDaemonRun(options.runtimeDir, options.launchNonce)
    }
`
const srcDiff = () => execFileSync('git', ['diff', '--', 'src'], { encoding: 'utf8' })

function runCase(side) {
  const { status, stdout } = spawnSync(
    '/bin/sh',
    [
      '-c',
      'exec node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/runtime-verification/macos-launchd-daemon/run-launchd-daemon-proof.mjs killed-start 2>&1'
    ],
    { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 15 * 60_000 }
  )
  writeFileSync(out(`${side}.log`), stdout)
  const report = join(temp, 'launchd-proof-killed-start.json')
  if (existsSync(report)) {
    copyFileSync(report, out(`${side}.json`))
  }
  const log = stdout.split('\n')
  for (const line of log.filter((text) =>
    /\[killed\]|FAILED|crashed \(pid|using Node|\] ok:|bun ready/.test(text)
  )) {
    say(`${side} | ${line}`)
  }
  const pid = /ok: Bun (\d+) was stopped after it wrote its run file/.exec(stdout)?.[1]
  if (!pid) {
    say(`SCRIPT FAULT ${side}: Bun was not stopped between its run file and the app's question`)
    red++
  }
  return { status, stdout, pid }
}

say(`commit ${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}`)
judge(srcDiff() === '', 'with: src is the commit, unchanged')
const fixed = runCase('with')
judge(fixed.status === 0, 'with: the case passes')
judge(fixed.stdout.includes('[killed] run files left: 0,'), 'with: no run file is left')
judge(
  fixed.stdout.includes('ok: the start without an answer is remembered'),
  'with: the mark is kept'
)
judge(!fixed.stdout.includes('daemon crashed (pid'), 'with: nothing is called a crash')
judge(
  fixed.stdout.includes('ok: the good start is reported as one after a slow start'),
  'with: Bun starts after the restart, with after_slow_start'
)

const text = readFileSync(product, 'utf8')
if (text.split(fix).length !== 2) {
  throw new Error('SCRIPT FAULT: the lines of the fix were not found once')
}
writeFileSync(
  product,
  text.replace(fix, () => '')
)
say(srcDiff())
const broken = runCase('without')
judge(broken.status !== 0, 'without: the case fails')
judge(
  broken.pid && broken.stdout.includes(`daemon crashed (pid ${broken.pid})`),
  'without: the daemon the app killed is called a crash'
)
judge(broken.stdout.includes('[killed] after the restart: failed,'), 'without: Bun is off')
judge(
  broken.stdout.includes('FAILED: the launchd daemon runs on bun-jit'),
  'without: it fails because the service is not on Bun after the restart'
)

// Recorded only: the watcher for SLOWSTART HOURLY compiles and stops a process.
const freezer = join(temp, 'freeze')
const sleeper = join(temp, 'sleeper')
writeFileSync(`${sleeper}.c`, '#include <unistd.h>\nint main(void) { sleep(60); return 0; }\n')
const cc = spawnSync('/usr/bin/cc', ['-Wall', '-O2', '-o', freezer, 'lab-src/lab/macd/freeze.c'], {
  encoding: 'utf8'
})
say(`freeze.c: cc ended ${cc.status} ${cc.stderr}`)
if (cc.status === 0) {
  execFileSync('/usr/bin/cc', ['-o', sleeper, `${sleeper}.c`])
  const watcher = spawn(freezer, [realpathSync(sleeper)])
  let seen = ''
  watcher.stdout.on('data', (chunk) => (seen += chunk))
  await delay(2_000)
  const child = spawn(sleeper)
  await delay(2_000)
  const state = spawnSync('/bin/ps', ['-o', 'state=', '-p', String(child.pid)], {
    encoding: 'utf8'
  })
  say(`freeze.c: sleeper ${child.pid}, state ${state.stdout.trim()}, said ${JSON.stringify(seen)}`)
  watcher.kill('SIGKILL')
  child.kill('SIGKILL')
}
process.exit(red ? 1 : 0)
