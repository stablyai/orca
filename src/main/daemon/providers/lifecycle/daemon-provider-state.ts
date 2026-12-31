import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { checkpointTerminalPaneAccounts } from '../../../pty/pane/terminal-pane-account-registry'
import { bindDeferredDaemonPreview } from './daemon-deferred-preview'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { hasInProcessTerminalSessions } from '../../../providers/pty/kill-all'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import {
  setKnownLocalDaemonPidReader,
  setLocalDaemonPidReader
} from '../../../memory/local-daemon-pid'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { newerDaemonRelayClients } from '../routing/daemon-newer-protocol-relay-clients'
import {
  getDaemonRuntimeDir as getRuntimeDir,
  getDaemonRuntimeDirPath
} from '../../launch/daemon-launch-paths'
import { readDaemonPidRecord as readDaemonPidRecordAt } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { ParsedDaemonPid } from '../../endpoint/identity/daemon-pid-file-parse'
import { shutdownLazyRelayClient } from '../../provider-relay/lazy-relay-daemon-host'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { DaemonClient } from '../../transport/client/daemon-client'
import {
  getAllDaemonAdapters,
  getCurrentDaemonAdapter,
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
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-adapter-options'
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
import { hasLiveOrUnprovenDaemonInDir } from '../../endpoint/publication/daemon-live-endpoint-scan'
import { runDeferredEmptyProof } from './daemon-provider-lazy-fences'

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
let adapter: DaemonProvider | null = null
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
  replaceDaemonProvider(newAdapter)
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
export const startDeferredDaemonForManualRestart = (restartOwner?: DaemonEndpointIdentity) =>
  startManualRestartDeferred(() => adapter, restartOwner)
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

/** Daemons kept only for their chats: each gave its terminals to the current daemon and starts no more.
 *  Never connect to ask: an empty daemon can exit when its only client leaves. */
export const chatOnlyDaemonProtocols = (): number[] =>
  [...retainedRelays]
    .filter((client) => client.getDaemonIdentity()?.retainedForChats)
    .map((client) => client.protocolVersion)

/** Protocols whose terminals the provider can list, plus those that no longer run any. */
export const askedDaemonProtocols = (provider: DaemonProvider): Set<number> =>
  new Set([
    ...getAllDaemonAdapters(provider).map((each) => each.protocolVersion),
    ...chatOnlyDaemonProtocols()
  ])

/** Degraded providers spawn fresh terminals in-process until their routing recovers to the daemon. */
export function daemonOwnsFreshPersistentPtys(): boolean {
  return adapter
    ? !(adapter instanceof DegradedDaemonPtyProvider && adapter.routesFreshSpawnsToLocalProvider)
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

/** Read the daemon's build from its record: it may outlive the app version now running. */
export const readDaemonPidRecord = (): ParsedDaemonPid | null =>
  readDaemonPidRecordAt(getDaemonEndpointFacts()?.pidPath ?? null)

export async function mayHaveUnadoptedDaemon(): Promise<boolean> {
  return hasLiveOrUnprovenDaemonInDir(getDaemonRuntimeDirPath(), {
    listedProtocols: adapter ? askedDaemonProtocols(adapter) : undefined
  })
}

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

// Keep module state and the quit-time provider reference in sync.
export function replaceDaemonProvider(newAdapter: DaemonProvider): void {
  adapter = newAdapter
  setLocalPtyProvider(newAdapter)
}

// Preserve warm sessions and unclean history so crashes while Orca is closed remain recoverable.
export async function disconnectDaemon(): Promise<void> {
  await cancelDeferredDaemonProviderInit('disconnect')
  await adapter?.disconnectOnly()
  adapter = null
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
  adapter = null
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

/** Like listLiveDaemonSessions, with the protocol of the daemon generation owning each session. */
async function listLiveDaemonSessionsWithProtocol(): Promise<DaemonSessionInfo[] | null> {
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
export async function listInProcessFallbackTerminals(): Promise<PtyProcessInfo[]> {
  return adapter instanceof DegradedDaemonPtyProvider ? adapter.fallback.listProcesses() : []
}

/** Every terminal that ends with this process: degraded fallback ones, or all of them when no daemon is installed. */
export async function listInProcessTerminals(): Promise<PtyProcessInfo[]> {
  if (adapter) {
    return listInProcessFallbackTerminals()
  }
  const local = getLocalPtyProvider()
  // A disconnected daemon provider stays installed as the local provider; it cannot be counted here.
  if (!(local instanceof LocalPtyProvider)) {
    throw new Error('No daemon is installed, and terminals do not run on the in-process provider')
  }
  return local.listProcesses()
}

export async function countInProcessTerminals(): Promise<number> {
  return (await listInProcessTerminals()).length
}

/** Atomically fence new daemon terminals and retire only an idle, single-generation daemon. */
export async function requestIdleDaemonRetirement(
  expected?: ReadonlyMap<DaemonPtyAdapter, string | null>,
  canDispatch?: () => boolean
): Promise<DaemonIdleRetirementResult> {
  if (!adapter || adapter instanceof DegradedDaemonPtyProvider) {
    return { state: 'unverifiable' }
  }
  if (adapter instanceof DaemonPtyRouter) {
    return adapter.requestIdleRetirement(expected, canDispatch)
  }
  const instance = expected?.get(adapter)
  if (expected && (expected.size !== 1 || !instance)) {
    return { state: 'unverifiable' }
  }
  return adapter.requestIdleRetirement(instance ?? undefined, canDispatch)
}

/** Whether an idle-retirement attempt left the daemon refusing new terminals. */
export function isDaemonTerminalAdmissionClosed(): boolean {
  if (!adapter || adapter instanceof DegradedDaemonPtyProvider) {
    return false
  }
  // Fresh terminals go to the current generation, behind the router's own fence.
  return (
    (adapter instanceof DaemonPtyRouter && adapter.retirement.admissionClosed) ||
    getCurrentDaemonAdapter(adapter).isIdleRetirementAdmissionClosed()
  )
}

/** The current daemon generation's last authenticated identity, even while disconnected. */
export function getCurrentDaemonLastAuthenticatedIdentity() {
  return adapter && !(adapter instanceof DegradedDaemonPtyProvider)
    ? (getCurrentDaemonAdapter(adapter).getLastAuthenticatedDaemonIdentity?.() ?? null)
    : null
}

/** The pid the current daemon generation last authenticated as, if it ever did. */
export const getCurrentDaemonPid = (): number | null =>
  getCurrentDaemonLastAuthenticatedIdentity()?.pid ?? null

/** Reopens terminal admission when an idle-retirement attempt did not retire the daemon. */
export function releaseDaemonRetirementFence(): void {
  if (adapter && !(adapter instanceof DegradedDaemonPtyProvider)) {
    adapter.releaseIdleRetirementFence()
  }
}

/** The current daemon's client when it can relay chat agents. */
export function getProviderRelayHostClient(): DaemonClient | null {
  return adapter && !(adapter instanceof DegradedDaemonPtyProvider)
    ? getCurrentDaemonAdapter(adapter).getProviderRelayClient()
    : null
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

export function getProviderProcessHostClient() {
  return adapter && !(adapter instanceof DegradedDaemonPtyProvider)
    ? getCurrentDaemonAdapter(adapter).getProviderProcessClient()
    : null
}
