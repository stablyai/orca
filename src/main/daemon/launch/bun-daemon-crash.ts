/** One crash of the Bun terminal daemon sends the app version that started it to Node. */
import { getBunDaemonFailureHandler } from '../../bun-runtime/bun-aot-runtime-health'
import { readSystemBootId } from '../../system/system-boot'
import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import {
  askWindowsLogonId,
  readBunDaemonRuns,
  readDaemonRuns,
  readOwnWindowsLogonId,
  removeBunDaemonRun,
  type BunDaemonRun,
  type DaemonRun
} from './bun-daemon-run-record'
import { reportFoundDaemonEnd } from '../observability/found-daemon-end'
import { SilentDaemonAnsweredError } from './silent-daemon'
import { waitForTargetProcessExit } from './daemon-process-exit-probe'
import type { OnIncumbentReplacedCallback } from './daemon-spawner-types'
import {
  DaemonConnectTimeoutError,
  DaemonHelloTimeoutError
} from '../protocol/daemon-connection-error'
import { DaemonClient } from '../transport/client/daemon-client'

/** A crashed daemon closes its socket a moment before its process is gone. */
const EXIT_WAIT_MS = 1_000

type LaunchCrashWatch = {
  onIncumbentReplaced: OnIncumbentReplacedCallback
  /** True when a runtime chosen earlier in this launch must be chosen again. */
  beforeSpawn: (lastOwner: DaemonPidOwner | null) => Promise<boolean>
  howEnded: (owner: DaemonPidOwner | null) => { leftBunRun: boolean; killedByApp: boolean }
}

/** Notices a crash from before this launch, one during it, and a hung daemon that it had to kill. */
export async function watchBunDaemonCrashes(
  runtimeDir: string,
  isPlannedRestart: boolean,
  onIncumbentReplaced?: OnIncumbentReplacedCallback,
  answeringNonce?: string | null
): Promise<LaunchCrashWatch> {
  const crashed = new Set<string>()
  const killed = new Set<string>()
  await settleCrashes(runtimeDir, crashed, answeringNonce)
  const running = new Map(
    (await readDaemonRuns(runtimeDir, ['bun', 'node'])).map((run) => [run.launchNonce, run])
  )
  let hung: DaemonRun | undefined
  return {
    onIncumbentReplaced: (owner, how) => {
      // Only a kill passes an owner without saying how it ended.
      if (how === undefined) {
        killed.add(owner?.launchNonce ?? '')
      }
      if (!isPlannedRestart && how === undefined) {
        const run = running.get(owner?.launchNonce ?? '')
        hung ??= run?.runtime === 'bun' ? run : undefined
      }
      onIncumbentReplaced?.(owner, how)
    },
    beforeSpawn: async (lastOwner) => {
      if (lastOwner && running.has(lastOwner.launchNonce ?? '')) {
        await waitForTargetProcessExit(lastOwner.pid, lastOwner, EXIT_WAIT_MS)
      }
      const afterHang = hung && (await getBunDaemonFailureHandler()?.('hung', hung.appVersion))
      return (await settleCrashes(runtimeDir, crashed)) || afterHang?.isThisVersion === true
    },
    howEnded: (owner) => ({
      leftBunRun: crashed.has(owner?.launchNonce ?? ''),
      killedByApp: isPlannedRestart || killed.has(owner?.launchNonce ?? '')
    })
  }
}

/**
 * Asks a daemon that just missed the app's own connection attempt once more, right before a Restart
 * ends it. Resolves how to count the hang once the daemon is gone; null when there is nothing to count.
 */
export async function findHungBunDaemon(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  owner: DaemonPidOwner,
  onlyIfSilent = false
): Promise<(() => Promise<void>) | null> {
  const onFailure = process.platform === 'darwin' ? getBunDaemonFailureHandler() : null
  // Only Bun daemons keep a run file; the stop removes it.
  const run =
    onFailure &&
    (await readBunDaemonRuns(runtimeDir)).find(
      ({ launchNonce, pid }) => launchNonce === owner.launchNonce && pid === owner.pid
    )
  if (!run) {
    return null
  }
  let isSilent = false
  let answered = false
  const client = new DaemonClient({
    socketPath,
    tokenPath,
    assertControlIdentity: () => {
      answered = true
    }
  })
  try {
    await client.ensureConnected()
  } catch (error) {
    isSilent =
      !answered &&
      (error instanceof DaemonHelloTimeoutError || error instanceof DaemonConnectTimeoutError)
  } finally {
    client.disconnect()
  }
  if (answered && onlyIfSilent) {
    throw new SilentDaemonAnsweredError('Daemon cleanup aborted: the silent daemon answered')
  }
  return isSilent ? async () => void (await onFailure('hung', run.appVersion, true)) : null
}

/** True when this app version must stop using Bun for its daemon. */
async function settleCrashes(
  runtimeDir: string,
  found: Set<string>,
  answeringNonce?: string | null
): Promise<boolean> {
  const onFailure = getBunDaemonFailureHandler()
  const left = await readDaemonRuns(runtimeDir, onFailure ? ['bun', 'node'] : ['node'])
  const runs = left.filter(({ launchNonce }) => launchNonce !== answeringNonce)
  const states = await Promise.all(runs.map(hasExited))
  const exited = runs.filter((_, index) => states[index])
  if (exited.length === 0) {
    return false
  }
  const isThisSession = await matchCurrentSession(exited)
  const crashed = exited.filter(isThisSession)
  let isThisVersionOff = false
  const unsaved = new Set<DaemonRun>()
  for (const run of crashed) {
    found.add(run.launchNonce)
    reportFoundDaemonEnd(run)
    if (run.runtime === 'node' || !onFailure) {
      continue
    }
    const { saved, isThisVersion } = await onFailure('crashed', run.appVersion)
    console.warn(
      `[daemon] The Bun terminal daemon crashed (pid ${run.pid}); Orca ${run.appVersion ?? ''} uses Node for it from now on`
    )
    isThisVersionOff ||= isThisVersion
    if (!saved) {
      // The next app start has to find it again.
      unsaved.add(run)
    }
  }
  const settled = exited.filter((run) => !unsaved.has(run))
  await Promise.all(settled.map((run) => removeBunDaemonRun(runtimeDir, run.launchNonce)))
  return isThisVersionOff
}

/** A restart or sign-out ends daemons too; when either can't be ruled out, nothing is counted. */
async function matchCurrentSession(
  exited: readonly DaemonRun[]
): Promise<(run: BunDaemonRun) => boolean> {
  const bootId = await readSystemBootId()
  if (process.platform !== 'win32') {
    return (run) => run.bootId === bootId
  }
  const hasBunRun = exited.some(({ runtime }) => runtime === 'bun')
  const logonId = readOwnWindowsLogonId() ?? (hasBunRun ? await askWindowsLogonId() : null)
  return (run) => run.bootId === bootId && logonId !== null && run.windowsLogonId === logonId
}

const hasExited = async (run: BunDaemonRun): Promise<boolean> =>
  (await inspectDaemonProcessIdentity(run.pid, {
    socketPath: run.socketPath,
    tokenPath: run.tokenPath,
    recorded: run,
    expectedLaunchNonce: run.launchNonce
  })) === 'mismatch'
