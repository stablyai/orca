import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { NODE_RUNTIME_DARWIN_MINIMUM_OS } from '../../../../shared/node-runtime/node-runtime-pin'
import { compareDottedVersions } from '../../../orcad/native-runtime/native-host-abi'
import { recordBunAotFallback } from '../../../runtime/bun-aot-runtime-health'
import { getMacDaemonBundleRoot, isMacBunDaemonBundled } from './macos-daemon-bundle'
import { startNodeDaemonStandby } from './macos-daemon-bundle-preparation'
import { setLastMacDaemonForkReason } from './macos-daemon-fork-reason'
import type { MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import {
  launchMacDaemonJob,
  nodePrepareByMs,
  type MacStableBundleLaunchResult
} from './macos-daemon-launchd'

/** Use a signed launchd helper to survive app updates; fallback result carries its per-call reason. */
export async function launchMacDaemonFromStableBundle(
  options: MacDaemonLaunchOptions,
  deadlineMs: number,
  signal?: AbortSignal
): Promise<MacStableBundleLaunchResult> {
  const ineligible = macLaunchdIneligibility(options)
  if (ineligible) {
    signal?.throwIfAborted()
    setLastMacDaemonForkReason(ineligible)
    return { kind: 'fallback', reason: ineligible }
  }
  // The JIT binary holds only the terminal daemon; the provider relay stays on Node.
  if (options.entryFileName !== 'daemon-relay-entry.js' && isMacBunDaemonBundled()) {
    const startedAt = performance.now()
    const standby = startNodeDaemonStandby(
      getMacDaemonBundleRoot(options.userDataPath),
      options.entryFileName,
      nodePrepareByMs(deadlineMs),
      signal
    )
    let result: MacStableBundleLaunchResult | undefined
    try {
      result = await launchMacDaemonJob(options, deadlineMs, signal, 'bun-jit')
    } finally {
      if (result?.kind !== 'fallback' || result.reason === 'endpoint-taken') {
        void standby.discard()
      }
    }
    if (result.kind === 'launched' || result.reason === 'endpoint-taken') {
      return result
    }
    await standby.settled()
    signal?.throwIfAborted()
    // The other reasons fail before Bun runs, so they say nothing about it.
    if (result.reason === 'exited-before-ready' || result.reason === 'deadline') {
      recordBunAotFallback('jit_daemon', `launchd_${result.reason}`, {
        elapsedMs: performance.now() - startedAt
      })
    }
    options = { ...options, launchNonce: randomUUID() }
  }
  return launchMacDaemonJob(options, deadlineMs, signal, 'node')
}

function macLaunchdIneligibility(
  options: MacDaemonLaunchOptions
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
