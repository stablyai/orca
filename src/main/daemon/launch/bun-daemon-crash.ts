/** One crash of the Bun terminal daemon sends the next ones of this app version to Node. */
import { getBunDaemonFailureHandler } from '../../bun-runtime/bun-aot-runtime-health'
import { readSystemBootId } from '../../system/system-boot'
import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import {
  readBunDaemonRuns,
  readWindowsLogonId,
  removeBunDaemonRun,
  type BunDaemonRun
} from './bun-daemon-run-record'
import { waitForTargetProcessExit } from './daemon-process-exit-probe'
import type { OnIncumbentReplacedCallback } from './daemon-spawner-types'

/** A crashed daemon closes its socket a moment before its process is gone. */
const EXIT_WAIT_MS = 1_000

type LaunchCrashWatch = {
  onIncumbentReplaced: OnIncumbentReplacedCallback
  /** True when a runtime chosen earlier in this launch must be chosen again. */
  beforeSpawn: (lastOwner: DaemonPidOwner | null) => Promise<boolean>
}

/** Notices a crash from before this launch, one during it, and a hung daemon that it had to kill. */
export async function watchBunDaemonCrashes(
  runtimeDir: string,
  isPlannedRestart: boolean,
  onIncumbentReplaced?: OnIncumbentReplacedCallback
): Promise<LaunchCrashWatch> {
  await settleCrashes(runtimeDir)
  const running = new Set((await readBunDaemonRuns(runtimeDir)).map((run) => run.launchNonce))
  let hung = false
  return {
    onIncumbentReplaced: (owner, how) => {
      // Only a kill passes an owner without saying how it ended.
      hung ||= !isPlannedRestart && how === undefined && running.has(owner?.launchNonce ?? '')
      onIncumbentReplaced?.(owner, how)
    },
    beforeSpawn: async (lastOwner) => {
      if (lastOwner && running.has(lastOwner.launchNonce ?? '')) {
        await waitForTargetProcessExit(lastOwner.pid, lastOwner, EXIT_WAIT_MS)
      }
      if (hung) {
        await getBunDaemonFailureHandler()?.('hung')
      }
      return (await settleCrashes(runtimeDir)) || hung
    }
  }
}

async function settleCrashes(runtimeDir: string): Promise<boolean> {
  const onFailure = getBunDaemonFailureHandler()
  const runs = onFailure ? await readBunDaemonRuns(runtimeDir) : []
  const states = await Promise.all(runs.map(hasExited))
  const exited = runs.filter((_, index) => states[index])
  if (!onFailure || exited.length === 0) {
    return false
  }
  const isThisSession = await matchCurrentSession()
  const crashed = exited.filter(isThisSession)
  if (crashed.length > 0) {
    console.warn(
      `[daemon] The Bun terminal daemon crashed (pid ${crashed.map((run) => run.pid).join(', ')}); this version uses Node for it from now on`
    )
    if (!(await onFailure('crashed'))) {
      // Unsaved, so the next app start has to find it again.
      return true
    }
  }
  await Promise.all(exited.map((run) => removeBunDaemonRun(runtimeDir, run.launchNonce)))
  return crashed.length > 0
}

/** A restart or sign-out ends daemons too; when either can't be ruled out, nothing is counted. */
async function matchCurrentSession(): Promise<(run: BunDaemonRun) => boolean> {
  const bootId = await readSystemBootId()
  if (process.platform !== 'win32') {
    return (run) => run.bootId === bootId
  }
  const logonId = await readWindowsLogonId()
  return (run) => run.bootId === bootId && logonId !== null && run.windowsLogonId === logonId
}

const hasExited = async (run: BunDaemonRun): Promise<boolean> =>
  (await inspectDaemonProcessIdentity(run.pid, {
    socketPath: run.socketPath,
    tokenPath: run.tokenPath,
    recorded: run,
    expectedLaunchNonce: run.launchNonce
  })) === 'mismatch'
