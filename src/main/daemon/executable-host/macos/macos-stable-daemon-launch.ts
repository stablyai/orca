import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { NODE_RUNTIME_DARWIN_MINIMUM_OS } from '../../../../shared/node-runtime/node-runtime-pin'
import { compareDottedVersions } from '../../../orcad/native-runtime/native-host-abi'
import { recordBunAotFallback } from '../../../bun-runtime/bun-aot-runtime-health'
import { resolveDaemonJitRuntimePath } from '../../../../shared/runtime/desktop-bun-aot-runtime'
import { getMacDaemonBundleRoot } from './macos-daemon-bundle'
import { loadDaemonSocketBindRefusal } from '../../endpoint/publication/daemon-unix-socket-path'
import { startNodeDaemonStandby } from './macos-daemon-bundle-preparation'
import { claimReadyMacDaemonJitCopy, findReadyMacDaemonJitCopy } from './macos-daemon-jit-copy'
import { markMacDaemonJitUsable } from './macos-daemon-jit-usability'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../../launch/local-pty-startup-timeout'
import { DAEMON_CHILD_STARTUP_TIMEOUT_MS } from '../../launch/daemon-launched-child-spawn'
import { msSinceWakeSignal } from '../../../power/wake-signal-clock'
import type { DaemonRuntime } from '../../protocol/daemon-hello-protocol'
import type { DaemonLaunchPolicy } from '../../launch/daemon-spawner-types'
import { setLastMacDaemonForkReason } from './macos-daemon-fork-reason'
import type { MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import {
  launchMacDaemonJob,
  STARTUP_TIMEOUT_MS,
  type MacStableBundleLaunchResult
} from './macos-daemon-launchd'

// The fork fallback's readiness wait plus the lease and adapter connects must still fit the gate.
export const MAC_STABLE_LAUNCH_HANDOFF_MS =
  LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS - DAEMON_CHILD_STARTUP_TIMEOUT_MS - 5_000

/** A failed Bun attempt used some of the budget; bootstrap is quick, and readiness still ends at the deadline. */
function nodePrepareAfterBunByMs(deadlineMs: number): number {
  return deadlineMs - STARTUP_TIMEOUT_MS
}

/** Use a signed launchd helper to survive app updates; fallback result carries its per-call reason. */
export async function launchMacDaemonFromStableBundle(
  options: MacDaemonLaunchOptions,
  deadlineMs = Date.now() + MAC_STABLE_LAUNCH_HANDOFF_MS,
  signal?: AbortSignal
): Promise<MacStableBundleLaunchResult> {
  const ineligible = macLaunchdIneligibility(options)
  if (ineligible) {
    signal?.throwIfAborted()
    setLastMacDaemonForkReason(ineligible)
    return { kind: 'fallback', reason: ineligible }
  }
  const bunBundle =
    mayRunOnBun(options) && resolveDaemonJitRuntimePath()
      ? await claimReadyMacDaemonJitCopy(
          getMacDaemonBundleRoot(options.userDataPath),
          getAppEnvironment().getVersion()
        )
      : null
  const { trace } = options
  if (bunBundle) {
    if (trace) {
      trace.runtime = 'bun'
    }
    const startedAt = performance.now()
    const standby = startNodeDaemonStandby(
      getMacDaemonBundleRoot(options.userDataPath),
      options.entryFileName,
      nodePrepareAfterBunByMs(deadlineMs),
      signal
    )
    let result: MacStableBundleLaunchResult | undefined
    try {
      result = await launchMacDaemonJob(options, deadlineMs, signal, bunBundle)
    } finally {
      if (result?.kind !== 'fallback' || result.reason === 'endpoint-taken') {
        void standby.discard()
      }
    }
    if (result.kind === 'launched' || result.reason === 'endpoint-taken') {
      return result
    }
    // A refused socket path fails every runtime alike, so it says nothing about Bun.
    if (await loadDaemonSocketBindRefusal(dirname(options.socketPath))) {
      void standby.discard()
      return result
    }
    const standbyCopy = await standby.settled()
    signal?.throwIfAborted()
    // The other reasons fail before Bun runs, so they say nothing about it. Running out of time may not either.
    if (result.reason === 'exited-before-ready' || result.reason === 'deadline') {
      const elapsedMs = performance.now() - startedAt
      const sinceWakeMs = msSinceWakeSignal('resume', Date.now())
      recordBunAotFallback('jit_daemon', `launchd_${result.reason}`, {
        elapsedMs,
        ...(result.reason === 'deadline'
          ? {
              missedStart:
                result.bunLaunch?.launch_step === 'before_bootstrap' ? 'not_started' : 'no_answer'
            }
          : {}),
        daemonLaunch: {
          ...result.bunLaunch,
          launch_slept: sinceWakeMs !== null && sinceWakeMs <= elapsedMs
        }
      })
    }
    if (trace) {
      trace.runtime = 'node_after_bun'
    }
    const nodeResult = await launchMacDaemonJob(
      { ...options, launchNonce: randomUUID() },
      deadlineMs,
      signal,
      undefined,
      nodePrepareAfterBunByMs(deadlineMs)
    )
    if (trace?.nodeCopy === 'ready' && standbyCopy && !standbyCopy.reused) {
      trace.nodeCopy = 'made'
    }
    return nodeResult
  }
  return launchMacDaemonJob(options, deadlineMs, signal)
}

/** The JIT binary holds only the terminal daemon; the provider relay stays on Node. */
const mayRunOnBun = ({ entryFileName }: Pick<MacDaemonLaunchOptions, 'entryFileName'>): boolean =>
  entryFileName !== 'daemon-relay-entry.js'

/** The runtime a launchd launch would start on now; null when this launch would not use launchd. */
export async function macLaunchdDaemonRuntime(
  options: Pick<DaemonLaunchPolicy, 'macosLoginSessionWatch'>
): Promise<DaemonRuntime | null> {
  if (macLaunchdIneligibility(options)) {
    return null
  }
  const environment = getAppEnvironment()
  const root = getMacDaemonBundleRoot(environment.getPath('userData'))
  return resolveDaemonJitRuntimePath() &&
    (await findReadyMacDaemonJitCopy(root, environment.getVersion()))
    ? 'bun'
    : 'node'
}

/** Called for adoptions too: the daemon already running may be Node. */
export function noteMacDaemonJitUse(
  options: Pick<DaemonLaunchPolicy, 'macosLoginSessionWatch' | 'entryFileName'>
): void {
  if (mayRunOnBun(options) && !macLaunchdIneligibility(options)) {
    markMacDaemonJitUsable()
  }
}

function macLaunchdIneligibility(
  options: Pick<DaemonLaunchPolicy, 'macosLoginSessionWatch'>
): 'not-eligible' | 'os-too-old' | null {
  // GUI login-session watching excludes serve mode.
  if (
    process.platform !== 'darwin' ||
    !options.macosLoginSessionWatch ||
    !getAppEnvironment().isPackaged()
  ) {
    return 'not-eligible'
  }
  // Older Macs need the fork path because the helper’s Node cannot load there.
  const systemVersion = process.getSystemVersion?.()
  if (!systemVersion || compareDottedVersions(systemVersion, NODE_RUNTIME_DARWIN_MINIMUM_OS) < 0) {
    return 'os-too-old'
  }
  return null
}
