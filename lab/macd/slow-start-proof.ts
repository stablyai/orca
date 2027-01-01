// SCRATCH, CI only: SLOWSTART in RULE.txt. Copied beside the repo's launchd proof of the commit under test; each step is a process of its own, as an app start is.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { setBunAotRuntimeHealthSink } from '../../../../src/main/bun-runtime/bun-aot-runtime-health'
import { daemonJitSelection } from '../../../../src/main/bun-runtime/bun-aot-staged-rollout'
import { macDaemonJobLabel } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-job-label'
import {
  describeMacDaemonCopy,
  getMacDaemonBundleRoot
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { findReadyMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { PROTOCOL_VERSION } from '../../../../src/main/daemon/protocol/daemon-protocol-version'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { createOutOfProcessLauncher } from '../../../../src/main/daemon/launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import {
  DAEMON_JIT_HELPERS,
  resolveDaemonJitRuntimePath
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import { bunAotRuntimeHealthSchema } from '../../../../src/shared/telemetry/schemas/telemetry-bun-aot-event-schemas'
import { Session } from './launchd-daemon-session'
import {
  freshProfile,
  JIT_VERSION,
  launch,
  phase,
  plantBrokenJitCopy,
  prepareCopy,
  profile,
  proveIdentity,
  publishAsset,
  report,
  requests,
  stop
} from './launchd-proof-app'
import { startApp } from './launchd-one-strike-proof'
import { run, type Runtime } from './macos-process-inspection'

const temp = process.env.RUNNER_TEMP!
const results = join(temp, 'slow-start-results.txt')
const freezer = join(temp, 'freeze')
const say = (line: string): void => {
  console.log(line)
  appendFileSync(results, `${line}\n`)
}
let failed = 0
const judge = (ok: unknown, name: string, detail: unknown = ''): void => {
  failed += ok ? 0 : 1
  say(
    `${ok ? 'PASS' : 'FAIL'} ${phase} ${name}${detail === '' ? '' : ` | ${JSON.stringify(detail)}`}`
  )
}
type Row = Record<string, unknown>
const rows: Row[] = []
setBunAotRuntimeHealthSink({
  isEnabled: () => true,
  track: (row) => {
    const { success, error } = bunAotRuntimeHealthSchema.safeParse(row)
    rows.push(row)
    say(`ROW ${phase} ${JSON.stringify(row)}`)
    judge(success, 'the row fits the strict schema', success ? '' : String(error))
    return true
  }
})
const misses = (): Row[] => rows.filter((row) => row.fallback_reason !== undefined)
const starts = (): Row[] => rows.filter((row) => row.ready_ms !== undefined)

const failures = (): string => join(profile.userData, 'runtime', 'bun-aot-failures')
const markPath = (): string =>
  join(failures(), `${JIT_VERSION}.${DAEMON_JIT_HELPERS.darwin}-unproven`)
const offPath = (): string => join(failures(), `${JIT_VERSION}.${DAEMON_JIT_HELPERS.darwin}.marker`)
const bunPattern = (): string => `${profile.userData}.*[-]-orca-internal-child`
const quiet = (program: string, args: string[]): string => {
  try {
    return run(program, args)
  } catch {
    return ''
  }
}
async function until(test: () => boolean): Promise<boolean> {
  for (let i = 0; i < 40 && !test(); i++) {
    await delay(100)
  }
  return test()
}

/** Stops the real Bun service as soon as it exists: launchd calls it running, and it never answers. */
async function freezeNextBun(): Promise<{ frozen: () => string; end: () => void }> {
  const root = getMacDaemonBundleRoot(profile.userData)
  const directory = await findReadyMacDaemonJitCopy(root, JIT_VERSION)
  if (!directory) {
    throw new Error('no Bun copy to freeze')
  }
  let output = ''
  const watcher = spawn(
    freezer,
    [realpathSync(describeMacDaemonCopy(directory, 'bun-jit').execPath)],
    {
      stdio: ['ignore', 'pipe', 'inherit']
    }
  )
  watcher.stdout.on('data', (chunk) => (output += String(chunk)))
  // Only a watcher that already looks can be in time.
  if (!(await until(() => output.includes('ready')))) {
    throw new Error('SCRIPT FAULT: the freezer did not start')
  }
  return {
    frozen: () => /frozen .*/.exec(output)?.[0] ?? '',
    end: () => void watcher.kill('SIGKILL')
  }
}

/** The launcher's own hook between its start and its spawn, as a slow look at a running service would use the time. */
async function launchAfter(waitMs: number): Promise<{ session: Session; readyMs: number }> {
  const dir = getDaemonRuntimeDir()
  const startedAt = performance.now()
  const handle = await createOutOfProcessLauncher(dir, {
    macosLoginSessionWatch: true,
    beforeDaemonSpawn: () => delay(waitMs)
  })({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir),
    pidPath: getDaemonPidPath(dir)
  })
  const session = new Session(handle)
  await session.client.ensureConnected()
  return { session, readyMs: Math.round(performance.now() - startedAt) }
}

/** The service is the expected one, under launchd, it serves a terminal, and nothing of Bun is left beside Node. */
async function proveService(session: Session, runtime: Runtime, readyMs: number): Promise<void> {
  await proveIdentity(session, runtime)
  judge(true, `the service runs on ${runtime} under launchd`, { readyMs })
  await session.openShell('t')
  judge((await session.shell('t', 'echo $((6*7))')) === '42', 'it serves a terminal')
  if (runtime === 'node') {
    const bun = quiet('/usr/bin/pgrep', ['-f', bunPattern()])
    judge(bun === '', 'no Bun process is left', bun)
    for (const suffix of [undefined, 'primary-ho']) {
      const label = macDaemonJobLabel(profile.userData, PROTOCOL_VERSION, suffix)
      const job = quiet('/bin/launchctl', ['print', `gui/${process.getuid!()}/${label}`])
      judge(
        !job.includes('--orca-internal-child'),
        `no Bun job is left under ${suffix ?? 'primary'}`
      )
    }
  }
}

async function startSecondInSession(): Promise<void> {
  const before = misses().length
  const next = await launch()
  await proveService(next.session, 'node', next.readyMs)
  judge(misses().length === before, 'the second start in the session did not try Bun')
  judge(!resolveDaemonJitRuntimePath(), 'Bun is held back for the session')
  await stop(next.session)
}

async function missWith(counted: 'first' | 'off'): Promise<void> {
  const freeze = await freezeNextBun()
  const { session, readyMs } = await launch()
  freeze.end()
  if (freeze.frozen() === '') {
    throw new Error('SCRIPT FAULT: Bun was not stopped, so the step says nothing')
  }
  say(`NOTE ${phase} ${freeze.frozen()} ms after its start`)
  await proveService(session, 'node', readyMs)
  const row = misses()[0]
  judge(
    misses().length === 1 && row?.fallback_reason === 'launchd_deadline',
    'one fallback row, launchd_deadline'
  )
  judge(row?.failure_counted === counted, `counted as ${counted}`)
  judge(
    row?.launch_step === 'waiting_for_answer' && row?.launch_job === 'running',
    'step and job are right'
  )
  judge(row?.launch_slept === false, 'no sleep reported')
  judge(await until(() => existsSync(markPath())), 'the mark is there')
  judge(
    await findReadyMacDaemonJitCopy(getMacDaemonBundleRoot(profile.userData), JIT_VERSION),
    'the checked Bun copy is still there'
  )
  if (counted === 'first') {
    judge(!existsSync(offPath()) && daemonJitSelection() === 'on', 'Bun is not off')
    await stop(session)
    await startSecondInSession()
  } else {
    judge(await until(() => existsSync(offPath())), 'the off marker is there')
    judge(daemonJitSelection() === 'failed', 'Bun is off for this version')
    await stop(session)
  }
}

const steps: Record<string, () => Promise<void>> = {
  'slow-prepare': async () => {
    run('/usr/bin/cc', ['-O2', '-o', freezer, join(process.cwd(), 'lab-src/lab/macd/freeze.c')])
    freshProfile('slow')
    await prepareCopy('bun-jit')
    await prepareCopy('node')
    writeFileSync(join(temp, 'slow-profile'), profile.userData)
  },
  'slow-early': async () => {
    const { session, readyMs } = await launchAfter(15_500)
    await proveService(session, 'node', readyMs)
    const row = misses()[0]
    judge(
      misses().length === 1 && row?.fallback_reason === 'launchd_deadline',
      'one fallback row, launchd_deadline'
    )
    judge(row?.failure_counted === 'no', 'counted as no')
    judge(
      row?.launch_step === 'before_bootstrap' && row?.launch_time_left === 'none',
      'step and time left are right'
    )
    judge(!existsSync(markPath()) && !existsSync(offPath()), 'no mark and no marker')
    await stop(session)
    await startSecondInSession()
  },
  'slow-control': async () => {
    const { session, readyMs } = await launch()
    await proveService(session, 'bun-jit', readyMs)
    judge(await until(() => starts().length === 1), 'one start row')
    judge(
      !('after_slow_start' in (starts()[0] ?? {})) && misses().length === 0,
      'an uncounted miss leaves no trace'
    )
    await stop(session)
  },
  'slow-first': () => missWith('first'),
  'slow-good': async () => {
    judge(existsSync(markPath()), 'the mark outlived the restart')
    const { session, readyMs } = await launch()
    await proveService(session, 'bun-jit', readyMs)
    judge(await until(() => starts()[0]?.after_slow_start === true), 'after_slow_start is set')
    judge(await until(() => !existsSync(markPath())), 'the mark is gone')
    await stop(session)
  },
  'slow-first-again': () => missWith('first'),
  'slow-second': () => missWith('off'),
  'slow-third': async () => {
    judge(daemonJitSelection() === 'failed' && !resolveDaemonJitRuntimePath(), 'Bun is still off')
    const { session, readyMs } = await launch()
    await proveService(session, 'node', readyMs)
    judge(misses().length === 0, 'no third try')
    await stop(session)
  },
  'slow-exits': async () => {
    freshProfile('slow-exits')
    await prepareCopy('node')
    await plantBrokenJitCopy('exits')
    await startApp(JIT_VERSION)
    const { session, readyMs } = await launch()
    await proveService(session, 'node', readyMs)
    const row = misses()[0]
    judge(
      misses().length === 1 && row?.fallback_reason === 'launchd_exited-before-ready',
      'one fallback row'
    )
    judge(row?.failure_counted === 'off' && !existsSync(markPath()), 'off at once, no mark')
    judge(await until(() => existsSync(offPath())), 'the off marker is there')
    await stop(session)
  }
}

export async function slowStart(): Promise<void> {
  const step = steps[phase]
  if (!step) {
    throw new Error(`unknown step ${phase}`)
  }
  try {
    if (phase !== 'slow-prepare' && phase !== 'slow-exits') {
      profile.userData = readFileSync(join(temp, 'slow-profile'), 'utf8')
      // Nothing to download, so a deleted copy cannot come back unseen.
      await publishAsset('none')
      await startApp(JIT_VERSION)
    }
    await step()
    judge(
      phase === 'slow-prepare' || phase === 'slow-exits' || requests.length === 0,
      'nothing was downloaded',
      requests
    )
  } catch (error) {
    judge(false, 'the step ran to its end', String(error))
  }
  report.rows = rows
  if (failed > 0) {
    throw new Error(`${phase}: ${failed} failed`)
  }
}
