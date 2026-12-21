/** Per-host chat naming journal: last agreed value, divergence, pending intent, uncertainty and pairing. */
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type PersistedRemoteRuntimeHostChatNamingPushState = NonNullable<
  GlobalSettings['remoteHostChatNamingPushState']
>

/** Per-host last agreed value, divergence flag, unresolved push intent, and its uncertainty; persisted so restarts keep all of them. */
export type RemoteRuntimeHostChatNamingPushState = {
  snapshots: Map<string, boolean>
  /** Value before the last flipping settlement; a later read of it may be a host rollback, not an edit. */
  previousSnapshots: Map<string, boolean>
  divergentHosts: Set<string>
  pendingIntents: Map<string, boolean>
  uncertainHosts: Set<string>
  /** A desktop change whose intent flush was refused, so no update reached the host. */
  unsentHosts: Set<string>
  /** Pairing each host's journal entry was recorded under; a re-paired host starts a fresh journal. */
  pairingRevisions: Map<string, number>
  /** Hosts whose loaded pending intent was promoted to uncertain here; not yet published to settings. */
  promotedUncertainHosts: readonly string[]
  readonly changeVersion: number
  onChange?: () => void
  isCurrent?: () => boolean
  /** Durably flushes the persisted state; awaited before an RPC may rely on a recorded intent. */
  persist?: (next?: PersistedRemoteRuntimeHostChatNamingPushState) => Promise<void>
}

export function createRemoteRuntimeHostChatNamingPushState(
  persisted: PersistedRemoteRuntimeHostChatNamingPushState = {},
  onChange?: () => void
): RemoteRuntimeHostChatNamingPushState {
  const snapshots = new Map<string, boolean>()
  const previousSnapshots = new Map<string, boolean>()
  const divergentHosts = new Set<string>()
  const pendingIntents = new Map<string, boolean>()
  const uncertainHosts = new Set<string>()
  const unsentHosts = new Set<string>()
  const pairingRevisions = new Map<string, number>()
  for (const [environmentId, entry] of Object.entries(persisted)) {
    if (typeof entry?.snapshot === 'boolean') {
      snapshots.set(environmentId, entry.snapshot)
    }
    if (typeof entry?.previousSnapshot === 'boolean') {
      previousSnapshots.set(environmentId, entry.previousSnapshot)
    }
    if (entry?.divergent === true) {
      divergentHosts.add(environmentId)
    }
    if (typeof entry?.pending === 'boolean') {
      pendingIntents.set(environmentId, entry.pending)
    }
    if (entry?.uncertain === true) {
      uncertainHosts.add(environmentId)
    }
    if (entry?.unsent === true) {
      unsentHosts.add(environmentId)
    }
    if (typeof entry?.pairingRevision === 'number') {
      pairingRevisions.set(environmentId, entry.pairingRevision)
    }
  }
  // A pending intent with no recorded outcome may already have been applied before a crash.
  const promotedUncertainHosts: string[] = []
  for (const environmentId of pendingIntents.keys()) {
    if (!divergentHosts.has(environmentId) && !uncertainHosts.has(environmentId)) {
      uncertainHosts.add(environmentId)
      promotedUncertainHosts.push(environmentId)
    }
  }
  let changeVersion = 0
  return {
    snapshots,
    previousSnapshots,
    divergentHosts,
    pendingIntents,
    uncertainHosts,
    unsentHosts,
    pairingRevisions,
    promotedUncertainHosts,
    get changeVersion() {
      return changeVersion
    },
    onChange: () => {
      changeVersion++
      onChange?.()
    }
  }
}

export function serializeRemoteRuntimeHostChatNamingPushState(
  state: RemoteRuntimeHostChatNamingPushState
): PersistedRemoteRuntimeHostChatNamingPushState {
  const persisted: PersistedRemoteRuntimeHostChatNamingPushState = {}
  const ids = new Set([
    ...state.snapshots.keys(),
    ...state.previousSnapshots.keys(),
    ...state.divergentHosts,
    ...state.pendingIntents.keys(),
    ...state.uncertainHosts,
    ...state.unsentHosts,
    ...state.pairingRevisions.keys()
  ])
  for (const environmentId of ids) {
    persisted[environmentId] = {
      ...(state.snapshots.has(environmentId)
        ? { snapshot: state.snapshots.get(environmentId) }
        : {}),
      ...(state.previousSnapshots.has(environmentId)
        ? { previousSnapshot: state.previousSnapshots.get(environmentId) }
        : {}),
      ...(state.divergentHosts.has(environmentId) ? { divergent: true } : {}),
      ...(state.pendingIntents.has(environmentId)
        ? { pending: state.pendingIntents.get(environmentId) }
        : {}),
      ...(state.uncertainHosts.has(environmentId) ? { uncertain: true } : {}),
      ...(state.unsentHosts.has(environmentId) ? { unsent: true } : {}),
      ...(state.pairingRevisions.has(environmentId)
        ? { pairingRevision: state.pairingRevisions.get(environmentId) }
        : {})
    }
  }
  return persisted
}

export type HostPushStateEntry = {
  snapshot: boolean | undefined
  previousSnapshot: boolean | undefined
  divergent: boolean
  pending: boolean | undefined
  uncertain: boolean
  unsent: boolean
  pairingRevision: number | undefined
}

/** Snapshot of one host's journal entry, so a failed flush can restore it (and republish) unchanged. */
export function captureHostState(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string
): HostPushStateEntry {
  return {
    snapshot: state.snapshots.get(environmentId),
    previousSnapshot: state.previousSnapshots.get(environmentId),
    divergent: state.divergentHosts.has(environmentId),
    pending: state.pendingIntents.get(environmentId),
    uncertain: state.uncertainHosts.has(environmentId),
    unsent: state.unsentHosts.has(environmentId),
    pairingRevision: state.pairingRevisions.get(environmentId)
  }
}

/** Whether the live entry still equals the captured one in every field, pairing included. */
export function hostStateMatches(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  entry: HostPushStateEntry
): boolean {
  const current = captureHostState(state, environmentId)
  return (
    current.snapshot === entry.snapshot &&
    current.previousSnapshot === entry.previousSnapshot &&
    current.divergent === entry.divergent &&
    current.pending === entry.pending &&
    current.uncertain === entry.uncertain &&
    current.unsent === entry.unsent &&
    current.pairingRevision === entry.pairingRevision
  )
}

export function restoreHostState(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  entry: HostPushStateEntry
): void {
  if (entry.snapshot === undefined) {
    state.snapshots.delete(environmentId)
  } else {
    state.snapshots.set(environmentId, entry.snapshot)
  }
  if (entry.previousSnapshot === undefined) {
    state.previousSnapshots.delete(environmentId)
  } else {
    state.previousSnapshots.set(environmentId, entry.previousSnapshot)
  }
  if (entry.divergent) {
    state.divergentHosts.add(environmentId)
  } else {
    state.divergentHosts.delete(environmentId)
  }
  if (entry.pending === undefined) {
    state.pendingIntents.delete(environmentId)
  } else {
    state.pendingIntents.set(environmentId, entry.pending)
  }
  if (entry.uncertain) {
    state.uncertainHosts.add(environmentId)
  } else {
    state.uncertainHosts.delete(environmentId)
  }
  if (entry.unsent) {
    state.unsentHosts.add(environmentId)
  } else {
    state.unsentHosts.delete(environmentId)
  }
  if (entry.pairingRevision === undefined) {
    state.pairingRevisions.delete(environmentId)
  } else {
    state.pairingRevisions.set(environmentId, entry.pairingRevision)
  }
  state.onChange?.()
}

export function bindPushStateToPairing(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  pairingRevision: number | undefined
): void {
  if (pairingRevision === undefined) {
    return
  }
  const stored = state.pairingRevisions.get(environmentId)
  if (stored === pairingRevision) {
    return
  }
  // An unversioned row cannot identify the host. Preserve only the need for explicit recovery.
  const recover =
    stored === undefined &&
    (state.pendingIntents.has(environmentId) || state.uncertainHosts.has(environmentId))
  state.snapshots.delete(environmentId)
  state.previousSnapshots.delete(environmentId)
  state.divergentHosts.delete(environmentId)
  state.pendingIntents.delete(environmentId)
  state.unsentHosts.delete(environmentId)
  if (recover) {
    state.uncertainHosts.add(environmentId)
  } else {
    state.uncertainHosts.delete(environmentId)
  }
  state.pairingRevisions.set(environmentId, pairingRevision)
  state.onChange?.()
}

// A different host may publish the entire journal while this flush is pending.
export async function settleHostState(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  snapshot: boolean | undefined,
  divergent: boolean,
  keepPaused = false,
  previousSnapshot?: boolean
): Promise<void> {
  const before = captureHostState(state, environmentId)
  const effectivePrevious = previousSnapshot ?? before.snapshot
  const settledPrevious =
    snapshot !== undefined && effectivePrevious !== undefined && effectivePrevious !== snapshot
      ? effectivePrevious
      : undefined
  for (let attempt = 0; ; attempt++) {
    const next = serializeRemoteRuntimeHostChatNamingPushState(state)
    const version = state.changeVersion
    const captured = JSON.stringify(next)
    next[environmentId] = {
      ...(snapshot !== undefined ? { snapshot } : {}),
      ...(settledPrevious !== undefined ? { previousSnapshot: settledPrevious } : {}),
      ...(keepPaused ? { uncertain: true } : {}),
      ...(divergent ? { divergent: true } : {}),
      ...(before.pairingRevision !== undefined ? { pairingRevision: before.pairingRevision } : {})
    }
    await state.persist?.(next)
    if (state.isCurrent?.() === false || !hostStateMatches(state, environmentId, before)) {
      throw new Error('Chat naming settlement was superseded.')
    }
    if (
      version === state.changeVersion &&
      JSON.stringify(serializeRemoteRuntimeHostChatNamingPushState(state)) === captured
    ) {
      break
    }
    if (attempt >= 2) {
      throw new Error('Chat naming journal changed during settlement.')
    }
  }
  restoreHostState(state, environmentId, {
    ...before,
    snapshot,
    previousSnapshot: settledPrevious,
    divergent,
    pending: undefined,
    uncertain: keepPaused,
    unsent: false
  })
}
