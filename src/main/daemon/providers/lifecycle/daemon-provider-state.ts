import { checkpointTerminalPaneAccounts } from '../../../runtime/terminal/identity/terminal-pane-account-registry'
import { bindDeferredDaemonPreview } from './daemon-deferred-preview'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { hasInProcessTerminalSessions } from '../../../ipc/pty/provider/kill-all'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import {
  setKnownLocalDaemonPidReader,
  setLocalDaemonPidReader
} from '../../../memory/local-daemon-pid'
import { isDegradedDaemonProvider } from '../routing/is-degraded-daemon-provider'
import { newerDaemonRelayClients } from '../routing/daemon-newer-protocol-relay-clients'
import {
  getDaemonRuntimeDir as getRuntimeDir,
  getDaemonRuntimeDirPath
} from '../../launch/daemon-launch-paths'
import { readDaemonPidRecord as readDaemonPidRecordAt } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { ParsedDaemonPid } from '../../endpoint/identity/daemon-pid-file-parse'
import { shutdownLazyRelayClient } from '../../provider-relay/lazy-relay-daemon-host'
import type { DaemonClient } from '../../transport/client/daemon-client'
import {
  getAllDaemonAdapters,
  getLegacyDaemonAdapters,
  listEveryDaemonGeneration,
  type DaemonProvider
} from './daemon-provider-routing'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import {
  getMacDaemonTccAttributionHealth,
  type MacDaemonTccAttributionHealth
} from '../../permissions/daemon-tcc-attribution'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonSessionInfo, SessionInfo } from '../../protocol/daemon-session-info'
import {
  canStartDeferredDaemonForManualRestart as canManualRestartDeferred,
  cancelDeferredDaemonProviderInit,
  clearDeferredDaemonProviderInitializer,
  ensureDeferredDaemonProviderInitialized,
  ensureDeferredDaemonProviderInitializedWithOutcome,
  getInFlightDaemonProviderInit,
  isDeferredDaemonIdleAndEligible as isDeferredIdleAndEligible,
  isDeferredDaemonInitPending as isDeferredInitPending,
  startDeferredDaemonProviderForManualRestart as startManualRestartDeferred
} from './daemon-provider-lazy-init'
import { runDeferredEmptyProof } from './daemon-provider-lazy-fences'
import {
  adapter,
  clearDaemonProvider,
  getCurrentDaemonPid,
  replaceDaemonProvider
} from './daemon-provider-access'

export {
  getCurrentDaemonPid,
  getCurrentDaemonLastAuthenticatedIdentity,
  getProviderProcessHostClient,
  getProviderRelayHostClient,
  isDaemonTerminalAdmissionClosed,
  releaseDaemonRetirementFence,
  replaceDaemonProvider,
  requestIdleDaemonRetirement
} from './daemon-provider-access'
export {
  cancelDeferredDaemonProviderInit,
  getDaemonLifecycleEpoch,
  getFullDaemonShutdownSeq,
  getInFlightDaemonProviderInit,
  hasDeferredDaemonInitFailed,
  registerDeferredDaemonProviderInitializer,
  waitForDrainingDaemonInits,
  type DeferredDaemonInitContext,
  type DeferredDaemonInitResult,
  type DeferredDaemonProviderInitializer
} from './daemon-provider-lazy-init'

let spawner: DaemonSpawner | null = null
let retainedRelays = new Set<DaemonClient>()

function disconnectRetainedRelays(): void {
  for (const client of retainedRelays) {
    client.disconnect()
  }
  retainedRelays.clear()
}

export function installDaemonProvider(
  newSpawner: DaemonSpawner | null,
  newAdapter: DaemonProvider,
  retained = new Set<DaemonClient>()
): void {
  disconnectRetainedRelays()
  retainedRelays = retained
  bindDeferredDaemonPreview(newAdapter, newSpawner?.getHandle() ?? null)
  clearDeferredDaemonProviderInitializer()
  spawner = newSpawner
  replaceDaemonProvider(newAdapter, 'startup')
  setLocalDaemonPidReader(() => readDaemonPidRecord()?.pid ?? null)
  setKnownLocalDaemonPidReader(getCurrentDaemonPid)
}

export const isDeferredDaemonInitPending = (): boolean => isDeferredInitPending(adapter !== null)
export const isDeferredDaemonIdleAndEligible = (): boolean =>
  isDeferredIdleAndEligible(adapter !== null)
export const canStartDeferredDaemonForManualRestart = (): boolean =>
  canManualRestartDeferred(adapter !== null)
export const ensureDaemonPtyProviderInitialized = () =>
  ensureDeferredDaemonProviderInitialized(() => adapter)
export const ensureDaemonPtyProviderInitializedWithOutcome = () =>
  ensureDeferredDaemonProviderInitializedWithOutcome(() => adapter)
export const startDeferredDaemonForManualRestart = () => startManualRestartDeferred(() => adapter)
export const getDaemonSpawner = (): DaemonSpawner | null => spawner

export const withDeferredDaemonEmptyProof = <T>(
  underFence: () => Promise<T>
): Promise<{ empty: true; value: T } | { empty: false }> =>
  runDeferredEmptyProof(
    {
      hasInstalledProvider: () => adapter !== null,
      hasInProcessSessions: hasInProcessTerminalSessions,
      isStableIdle: isDeferredDaemonIdleAndEligible,
      getInFlight: getInFlightDaemonProviderInit
    },
    underFence
  )

export const isDeferredDaemonProvenEmpty = (): Promise<boolean> =>
  withDeferredDaemonEmptyProof(async () => {}).then(
    (result) => result.empty,
    () => false
  )

export const getRetainedRelayClients = (): Set<DaemonClient> => retainedRelays

/** Degraded providers spawn fresh terminals in-process until their routing recovers to the daemon. */
export function daemonOwnsFreshPersistentPtys(): boolean {
  return adapter
    ? !(isDegradedDaemonProvider(adapter) && adapter.routesFreshSpawnsToLocalProvider)
    : isDeferredDaemonInitPending()
}

/** True when any daemon adapter (including degraded, which keeps live sessions) is installed or deferred init is eligible. */
export const canRecoverPersistentLocalPtys = (): boolean =>
  adapter !== null || isDeferredDaemonInitPending()

/** Endpoint coordinates of the daemon this process installed, for out-of-band health probes. */
export function getDaemonEndpointFacts() {
  if (!adapter) {
    return null
  }
  const runtimeDir = getDaemonRuntimeDirPath()
  return {
    runtimeDir,
    socketPath: getDaemonSocketPath(runtimeDir),
    tokenPath: getDaemonTokenPath(runtimeDir),
    pidPath: getDaemonPidPath(runtimeDir),
    protocolVersion: PROTOCOL_VERSION
  }
}

export type DaemonEndpointFacts = NonNullable<ReturnType<typeof getDaemonEndpointFacts>>

/** Read the daemon's build from its record: it may outlive the app version now running. */
export const readDaemonPidRecord = (): ParsedDaemonPid | null =>
  readDaemonPidRecordAt(getDaemonEndpointFacts()?.pidPath ?? null)

export const getDaemonProvider = (): DaemonProvider | null => adapter

/** True for a terminal on a kept-alive older daemon whose protocol matches; never for an SSH pane. */
export function isTerminalOnLegacyDaemon(
  ptyId: string,
  matches: (protocolVersion: number) => boolean
): boolean {
  return adapter
    ? getLegacyDaemonAdapters(adapter).some(
        (legacy) => matches(legacy.protocolVersion) && legacy.hasPty(ptyId)
      )
    : false
}

// Read attribution on demand so Settings describes the daemon currently serving terminals.
export async function getCurrentDaemonMacTccAttributionHealth(): Promise<MacDaemonTccAttributionHealth> {
  if (!adapter && isDeferredDaemonInitPending()) {
    return 'unknown'
  }
  const runtimeDir = getRuntimeDir()
  return getMacDaemonTccAttributionHealth(
    runtimeDir,
    getDaemonSocketPath(runtimeDir),
    getDaemonTokenPath(runtimeDir)
  )
}

// Preserve warm sessions and unclean history so crashes while Orca is closed remain recoverable.
export async function disconnectDaemon(): Promise<void> {
  await cancelDeferredDaemonProviderInit('disconnect')
  await adapter?.disconnectOnly()
  clearDaemonProvider()
  disconnectRetainedRelays()
  await Promise.all([shutdownLazyRelayClient(), checkpointTerminalPaneAccounts()])
}

/** Uninstall has already stopped its approved targets and must never kill through stale handles. */
export async function shutdownDaemon(
  mode: 'kill' | 'release-after-uninstall' = 'kill'
): Promise<void> {
  await cancelDeferredDaemonProviderInit(mode === 'kill' ? 'shutdown-kill' : 'disconnect')
  let primaryRuntimeDir: string | null = null
  try {
    primaryRuntimeDir = getDaemonRuntimeDirPath()
  } catch {
    primaryRuntimeDir = null
  }
  adapter?.dispose()
  clearDaemonProvider()
  disconnectRetainedRelays()
  if (mode === 'kill') {
    await spawner?.shutdown()
  }
  spawner = null
  await shutdownLazyRelayClient({ killDaemon: mode === 'kill', primaryRuntimeDir })
}

/** Returns null unless every daemon generation answered (or deferred startup is proven empty); with `ptyIds`, asks about those terminals alone. */
export async function listLiveDaemonPtyIds(ptyIds?: readonly string[]): Promise<string[] | null> {
  const opts = ptyIds ? { ptyIds, targetOwnerOnly: true } : undefined
  const empty = !adapter && (await isDeferredDaemonProvenEmpty())
  return adapter
    ? listEveryDaemonGeneration(adapter, async (a) =>
        (await a.listProcesses(opts)).map((p) => p.id)
      )
    : empty
      ? []
      : null
}

/** Returns null unless every daemon generation supplied an authoritative session inventory. */
export async function listLiveDaemonSessions(): Promise<SessionInfo[] | null> {
  const sessions = await listLiveDaemonSessionsWithProtocol()
  return sessions?.map(({ protocolVersion: _protocolVersion, ...session }) => session) ?? null
}

/** Live sessions plus chat relays across every daemon generation; null when one cannot answer. */
export async function countLiveDaemonSessionsAndRelays(): Promise<number | null> {
  const counts = adapter
    ? await listEveryDaemonGeneration(adapter, async (a) => {
        const { sessions, liveRelays } = await a.listSessionsAndRelays()
        return [sessions.length + liveRelays]
      })
    : null
  return counts?.reduce((sum, count) => sum + count, 0) ?? null
}

/** Like listLiveDaemonSessions, with the protocol of the daemon generation owning each session. */
export async function listLiveDaemonSessionsWithProtocol(): Promise<DaemonSessionInfo[] | null> {
  return adapter
    ? listEveryDaemonGeneration(adapter, async (a) =>
        (await a.listSessions()).map((session) => ({
          ...session,
          protocolVersion: a.protocolVersion
        }))
      )
    : null
}

/** Terminals the degraded provider ran in-process; none outside degraded mode. */
export async function countInProcessFallbackTerminals(): Promise<number> {
  return isDegradedDaemonProvider(adapter) ? (await adapter.fallback.listProcesses()).length : 0
}

/** Every terminal that ends with this process: degraded fallback ones, or all of them when no daemon is installed. */
export async function countInProcessTerminals(): Promise<number> {
  if (adapter) {
    return countInProcessFallbackTerminals()
  }
  const local = getLocalPtyProvider()
  // A disconnected daemon provider stays installed as the local provider; it cannot be counted here.
  if (!(local instanceof LocalPtyProvider)) {
    throw new Error('No daemon is installed, and terminals do not run on the in-process provider')
  }
  return (await local.listProcesses()).length
}

/** Every daemon generation's relay-capable client, current first, then newer ones (relays only). */
export function getProviderRelayHostClients(): DaemonClient[] {
  // A failed daemon start still leaves newer daemons found before it reachable for their chats.
  if (!adapter) {
    return newerDaemonRelayClients()
  }
  return [
    ...getAllDaemonAdapters(adapter)
      .map((each) => each.getProviderRelayClient())
      .filter((client): client is DaemonClient => client !== null),
    ...retainedRelays,
    ...newerDaemonRelayClients()
  ]
}
