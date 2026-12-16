import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { shutdownDegradedFallbackSessions } from '../routing/degraded-daemon-fallback-shutdown'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { recoverRetiredMacDaemonJobs } from '../../executable-host/macos/macos-retired-daemon-recovery'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  currentLazyRelayClient,
  releaseCurrentLazyRelayClient,
  relayRuntimeDirFor
} from '../../provider-relay/lazy-relay-daemon-host'
import {
  providerRelayChannel,
  providerRelayChannelBound
} from '../../../provider-relay/provider-relay-channel'
import type { DaemonClient } from '../../transport/client/daemon-client'
import {
  getDaemonSpawner,
  startDeferredDaemonForManualRestart,
  waitForDrainingDaemonInits
} from './daemon-provider-state'
import type { RestartDaemonResult } from './daemon-restart-state'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import { hasPendingElevatedTerminalRestart } from '../../../windows/windows-terminal-restart-request'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { getCurrentDaemonAdapter } from './daemon-provider-routing'

export function endProviderRelaysOfStoppedHost(client: DaemonClient | null): void {
  if (client && providerRelayChannelBound(client)) {
    providerRelayChannel(client).hostStopped()
  }
}

/** Stops only the current protocol relay generation while preserving older kept relay clients. */
export async function cleanupCurrentProtocolRelayDaemon(
  runtimeDir: string,
  isCanceled: () => boolean
): Promise<number> {
  const client = currentLazyRelayClient()
  const identity = client?.getDaemonIdentity()
  const relayCleanup = await cleanupDaemonForProtocol(
    relayRuntimeDirFor(runtimeDir),
    PROTOCOL_VERSION,
    identity ?? undefined,
    { isCanceled }
  ).catch((error: unknown) => {
    console.warn(
      `[daemon] Provider-relay daemon cleanup failed during restart: ${error instanceof Error ? error.message : String(error)}`
    )
    return null
  })
  if (relayCleanup?.cleaned) {
    const connected = client?.getDaemonIdentity()
    if (!connected || connected.launchNonce === identity?.launchNonce) {
      releaseCurrentLazyRelayClient(client)
      endProviderRelaysOfStoppedHost(client ?? null)
    }
  }
  return relayCleanup?.killedRelayCount ?? 0
}

export function requireFreshDaemonLaunch(handle: DaemonProcessHandle | null): string {
  if (!handle?.launchNonce || handle.adopted || handle.mode) {
    throw new Error('Terminal daemon restart failed to launch a fresh daemon')
  }
  return handle.launchNonce
}

export async function restartDeferredOrRetryableDaemon(
  isRestartCanceled: () => boolean
): Promise<RestartDaemonResult & { restartAdopted?: true }> {
  // Never drain fallback PTYs or launch a second daemon while a timed-out/aborted launcher is still running.
  if (!(await waitForDrainingDaemonInits())) {
    throw new Error('Previous terminal daemon startup is still stopping; try again in a moment')
  }
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const runtimeDir = getDaemonRuntimeDirPath()
  const local = getLocalPtyProvider()
  const fallbackKilledCount =
    local instanceof LocalPtyProvider
      ? await shutdownDegradedFallbackSessions(new Map(), local, isRestartCanceled)
      : 0
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  await recoverRetiredMacDaemonJobs(runtimeDir).catch((error: unknown) => {
    console.warn(
      `[daemon] Retired macOS terminal service recovery failed: ${error instanceof Error ? error.message : String(error)}`
    )
  })
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const killedRelayCount = await cleanupCurrentProtocolRelayDaemon(runtimeDir, isRestartCanceled)
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const provider = await startDeferredDaemonForManualRestart()
  if (!provider) {
    throw new Error('Failed to start terminal daemon')
  }
  const killedCount = fallbackKilledCount + killedRelayCount
  const handle = getDaemonSpawner()?.getHandle() ?? null
  // The administrator request also covers an incumbent adopted during deferred startup.
  if (hasPendingElevatedTerminalRestart() && handle?.adopted) {
    return { killedCount, restartAdopted: true }
  }
  if (provider instanceof DegradedDaemonPtyProvider) {
    throw new Error('The terminal daemon is still in degraded mode')
  }
  await getCurrentDaemonAdapter(provider).assertRestartHealth(requireFreshDaemonLaunch(handle))
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  return { killedCount }
}
