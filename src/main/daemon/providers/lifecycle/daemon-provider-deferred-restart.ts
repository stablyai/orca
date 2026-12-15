import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { markLocalPtyReplacedByRestart } from '../../../providers/local-pty/local-pty-provider-state'
import { cancelAllPendingLocalPtySpawns } from '../../../providers/local-pty/local-pty-spawn-state'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { recoverRetiredMacDaemonJobs } from '../../executable-host/macos/macos-retired-daemon-recovery'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  relayRuntimeDirFor,
  releaseCurrentLazyRelayClient
} from '../../provider-relay/lazy-relay-daemon-host'
import {
  providerRelayChannel,
  providerRelayChannelBound
} from '../../../provider-relay/provider-relay-channel'
import type { DaemonClient } from '../../transport/client/daemon-client'
import {
  startDeferredDaemonForManualRestart,
  waitForDrainingDaemonInits
} from './daemon-provider-state'
import type { RestartDaemonResult } from './daemon-restart-state'

export function endProviderRelaysOfStoppedHost(client: DaemonClient | null): void {
  if (client && providerRelayChannelBound(client)) {
    providerRelayChannel(client).hostStopped()
  }
}

/** Stops only the current protocol relay generation while preserving older kept relay clients. */
export async function cleanupCurrentProtocolRelayDaemon(runtimeDir: string): Promise<number> {
  const relayClient = releaseCurrentLazyRelayClient()
  const relayCleanup = await cleanupDaemonForProtocol(
    relayRuntimeDirFor(runtimeDir),
    PROTOCOL_VERSION
  ).catch((error: unknown) => {
    console.warn(
      `[daemon] Provider-relay daemon cleanup failed during restart: ${error instanceof Error ? error.message : String(error)}`
    )
    return null
  })
  if (relayCleanup?.cleaned) {
    endProviderRelaysOfStoppedHost(relayClient)
  }
  return relayCleanup?.killedRelayCount ?? 0
}

async function drainLocalFallbackTerminals(): Promise<number> {
  cancelAllPendingLocalPtySpawns()
  const local = getLocalPtyProvider()
  if (!(local instanceof LocalPtyProvider)) {
    return 0
  }
  const processes = await local.listProcesses()
  if (processes.length === 0) {
    return 0
  }
  // Mark each exact live incarnation as replaced before shutdown so panes arm restart replacement instead of closing.
  for (const proc of processes) {
    markLocalPtyReplacedByRestart(proc.id)
  }
  const results = await Promise.allSettled(
    processes.map((proc) => local.shutdown(proc.id, { immediate: true }))
  )
  const failed = results.filter((result) => result.status === 'rejected')
  if (failed.length > 0) {
    console.warn(
      `[daemon] ${failed.length} local fallback PTY session(s) failed to shut down during daemon restart; continuing restart`
    )
  }
  return processes.length
}

export async function restartDeferredOrRetryableDaemon(
  isRestartCanceled: () => boolean
): Promise<RestartDaemonResult> {
  // Never drain fallback PTYs or launch a second daemon while a timed-out/aborted launcher is still running.
  if (!(await waitForDrainingDaemonInits())) {
    throw new Error('Previous terminal daemon startup is still stopping; try again in a moment')
  }
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const runtimeDir = getDaemonRuntimeDirPath()
  const fallbackKilledCount = await drainLocalFallbackTerminals()
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  await recoverRetiredMacDaemonJobs(runtimeDir).catch((error: unknown) => {
    console.warn(
      `[daemon] Retired macOS terminal service recovery failed: ${error instanceof Error ? error.message : String(error)}`
    )
  })
  const killedRelayCount = await cleanupCurrentProtocolRelayDaemon(runtimeDir)
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const provider = await startDeferredDaemonForManualRestart()
  if (!provider) {
    throw new Error('Failed to start terminal daemon')
  }
  return { killedCount: fallbackKilledCount + killedRelayCount }
}
