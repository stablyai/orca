import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { shutdownDegradedFallbackSessions } from '../routing/degraded-daemon-fallback-shutdown'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { recoverRetiredMacDaemonJobs } from '../../executable-host/macos/macos-retired-daemon-recovery'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  adoptExistingLazyRelayClients,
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
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  assertDaemonEndpointOwner,
  DaemonEndpointOwnershipError
} from '../../launch/daemon-endpoint-adoption'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'

export function endProviderRelaysOfStoppedHost(client: DaemonClient | null): void {
  if (client && providerRelayChannelBound(client)) {
    providerRelayChannel(client).hostStopped()
  }
}

export function currentRestartRelay() {
  const client = currentLazyRelayClient()
  const identity = client?.getDaemonIdentity()
  return client && identity ? { client, identity } : null
}

type RestartRelay = ReturnType<typeof currentRestartRelay>

export async function discoverRestartRelay(runtimeDir: string): Promise<RestartRelay> {
  await adoptExistingLazyRelayClients(runtimeDir)
  return currentRestartRelay()
}

export async function verifyRestartRelay(
  runtimeDir: string,
  relay: RestartRelay,
  confirmed?: DaemonEndpointIdentity
): Promise<void> {
  if (!confirmed || !relay || !sameEndpointIdentity(confirmed, relay.identity)) {
    throw new DaemonEndpointOwnershipError('The provider relay changed before restart')
  }
  await assertDaemonEndpointOwner(relayRuntimeDirFor(runtimeDir), confirmed, false)
}

/** Stops only the current protocol relay generation while preserving older kept relay clients. */
export async function cleanupCurrentProtocolRelayDaemon(
  runtimeDir: string,
  isCanceled: () => boolean,
  approved: RestartRelay
): Promise<{ killedCount: number; failure?: 'stale' | 'partial' }> {
  const relayCleanup = await cleanupDaemonForProtocol(
    relayRuntimeDirFor(runtimeDir),
    PROTOCOL_VERSION,
    approved?.identity,
    { isCanceled, idleOnly: !approved }
  ).catch((error: unknown) => {
    console.warn(
      `[daemon] Provider-relay daemon cleanup failed during restart: ${error instanceof Error ? error.message : String(error)}`
    )
    return error instanceof DaemonEndpointOwnershipError ? ('stale' as const) : ('partial' as const)
  })
  if (typeof relayCleanup === 'string') {
    return approved ? { killedCount: 0, failure: relayCleanup } : { killedCount: 0 }
  }
  const killedCount = relayCleanup.killedRelayCount ?? 0
  if (approved) {
    const connected = approved.client.getDaemonIdentity()
    const current = currentRestartRelay()
    if (
      !relayCleanup.cleaned ||
      (connected && !sameEndpointIdentity(connected, approved.identity))
    ) {
      return { killedCount: 0, failure: 'stale' }
    }
    releaseCurrentLazyRelayClient(approved.client)
    endProviderRelaysOfStoppedHost(approved.client)
    if (current && !sameEndpointIdentity(current.identity, approved.identity)) {
      return { killedCount, failure: 'stale' }
    }
  }
  return { killedCount }
}

export function requireFreshDaemonLaunch(handle: DaemonProcessHandle | null): string {
  if (handle?.adopted || handle?.inheritedSessions) {
    throw new DaemonEndpointOwnershipError(
      'A different terminal daemon was discovered during restart'
    )
  }
  if (!handle?.launchNonce || handle.mode) {
    throw new Error('Terminal daemon restart failed to launch a fresh daemon')
  }
  return handle.launchNonce
}

export async function recoverRetiredJobsForRestart(runtimeDir: string): Promise<void> {
  await recoverRetiredMacDaemonJobs(runtimeDir).catch((error: unknown) => {
    console.warn(
      `[daemon] Retired macOS terminal service recovery failed: ${error instanceof Error ? error.message : String(error)}`
    )
  })
}

export async function restartDeferredOrRetryableDaemon(
  isRestartCanceled: () => boolean
): Promise<number> {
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
  await recoverRetiredJobsForRestart(runtimeDir)
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const provider = await startDeferredDaemonForManualRestart()
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  if (!provider) {
    throw new Error('Failed to start terminal daemon')
  }
  const handle = getDaemonSpawner()?.getHandle() ?? null
  if (!handle?.adopted && !handle?.inheritedSessions) {
    if (provider instanceof DegradedDaemonPtyProvider) {
      throw new Error('The terminal daemon is still in degraded mode')
    }
    requireFreshDaemonLaunch(handle)
  }
  return fallbackKilledCount
}
