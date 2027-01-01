// SCRATCH, CI only: KILLED START in RULE.txt. Runs the PR's own launchd proof case on one side, each on its own Mac: with the fix, or with only the fix's lines taken out.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
if (process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('CI only')
}
const { RUNNER_TEMP: temp, SIDE: side } = process.env
if (side !== 'with' && side !== 'without') {
  throw new Error(`SCRIPT FAULT: unknown side ${side}`)
}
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

function runCase() {
  const report = join(temp, 'launchd-proof-killed-start.json')
  // A report of anything before this run must not pass for its own.
  rmSync(report, { force: true })
  const { status, stdout } = spawnSync(
    '/bin/sh',
    [
      '-c',
      'exec node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/runtime-verification/macos-launchd-daemon/run-launchd-daemon-proof.mjs killed-start 2>&1'
    ],
    { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 15 * 60_000 }
  )
  writeFileSync(out(`${side}.log`), stdout)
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
  const reached = Boolean(pid) && stdout.includes('ok: the app killed it')
  judge(reached, `${side}: the case reached the kill of the frozen Bun`)
  return { status, stdout, pid, reached }
}

say(`commit ${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}`)
judge(srcDiff() === '', `${side}: src is the commit, unchanged, before this side starts`)
if (side === 'with') {
  const fixed = runCase()
  judge(fixed.reached && fixed.status === 0, 'with: the case passes')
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
} else {
  const text = readFileSync(product, 'utf8')
  if (text.split(fix).length !== 2) {
    throw new Error('SCRIPT FAULT: the lines of the fix were not found once')
  }
  writeFileSync(
    product,
    text.replace(fix, () => '')
  )
  say(srcDiff())
  const broken = runCase()
  judge(broken.reached && broken.status !== 0, 'without: the case reached the kill, and then fails')
  judge(
    broken.pid && broken.stdout.includes(`daemon crashed (pid ${broken.pid})`),
    'without: the daemon the app killed is called a crash'
  )
  judge(broken.stdout.includes('[killed] after the restart: failed,'), 'without: Bun is off')
  judge(
    broken.stdout.includes('FAILED: the launchd daemon runs on bun-jit'),
    'without: it fails because the service is not on Bun after the restart'
  )
}
process.exit(red ? 1 : 0)
