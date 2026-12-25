import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { getEnvironmentSshStateGeneration } from '@/store/slices/ssh/runtime-environment-ssh'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AppState } from '../../../store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  isFollowableRelayedWslHost,
  relayedWslHostsSnapshot
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'

export type RuntimeEnvironmentStoreSyncState = Pick<
  AppState,
  'runtimeEnvironments' | 'settings' | 'sshStateByEnvironment'
> & {
  runtimeStatusByEnvironmentId: RuntimeStatuses
  /** Paired machines' own WSL hosts, as last listed (relayed-wsl-hosts.ts); not store state. */
  relayedWslHosts?: ReadonlyMap<string, RelayedWslHostView>
}

export function pickRuntimeEnvironmentSyncState(
  state: AppState,
  statuses: RuntimeStatuses
): RuntimeEnvironmentStoreSyncState {
  return {
    runtimeEnvironments: state.runtimeEnvironments,
    settings: state.settings,
    sshStateByEnvironment: state.sshStateByEnvironment,
    runtimeStatusByEnvironmentId: statuses,
    relayedWslHosts: relayedWslHostsSnapshot()
  }
}

/** One call per publication; only a write touching these inputs builds the picked views. */
export function runtimeEnvironmentSyncWrites(
  handle: (
    state: RuntimeEnvironmentStoreSyncState,
    previous: RuntimeEnvironmentStoreSyncState
  ) => void
) {
  return (
    state: AppState,
    previous: AppState,
    statuses: RuntimeStatuses,
    previousStatuses: RuntimeStatuses
  ): void => {
    if (
      statuses === previousStatuses &&
      state.runtimeEnvironments === previous.runtimeEnvironments &&
      state.sshStateByEnvironment === previous.sshStateByEnvironment &&
      state.settings === previous.settings
    ) {
      return
    }
    handle(
      pickRuntimeEnvironmentSyncState(state, statuses),
      pickRuntimeEnvironmentSyncState(previous, previousStatuses)
    )
  }
}

function getActiveRuntimeEnvironmentId(state: RuntimeEnvironmentStoreSyncState): string | null {
  return state.settings?.activeRuntimeEnvironmentId?.trim() || null
}

export function getRuntimeClientEventEnvironmentIds(
  state: RuntimeEnvironmentStoreSyncState
): string[] {
  const ids = new Set<string>()
  const activeEnvironmentId = getActiveRuntimeEnvironmentId(state)
  if (activeEnvironmentId) {
    ids.add(activeEnvironmentId)
  }
  for (const environment of state.runtimeEnvironments ?? []) {
    if (isRuntimeHostStillInContact(state, environment.id)) {
      ids.add(environment.id)
    }
  }
  // A shared agent's host is in no paired-server row; its status says it is one.
  for (const [environmentId, entry] of state.runtimeStatusByEnvironmentId ?? []) {
    if (entry.snapshot?.sharedHost && isRuntimeHostStillInContact(state, environmentId)) {
      ids.add(environmentId)
    }
  }
  // A paired machine's own WSL host streams through that machine while the machine lists it as
  // reachable and awake and is itself in contact; a stopped or idle-stopped host gets no stream,
  // since opening one would start it with no one asking.
  for (const host of state.relayedWslHosts?.values() ?? []) {
    if (
      isFollowableRelayedWslHost(host) &&
      isRuntimeHostStillInContact(state, host.pairedEnvironmentId)
    ) {
      ids.add(host.environmentId)
    }
  }
  return [...ids]
}

/** Use transport evidence, not nullable probe status: unverifiable probes can coexist with live events and must not drop subscriptions (docs/agents-md-refs/ssh-execution-boundary.md). */
function isRuntimeHostStillInContact(
  state: RuntimeEnvironmentStoreSyncState,
  environmentId: string
): boolean {
  return isConnectedRuntimeHostState(
    runtimeHostConnectionStateForEntry(state.runtimeStatusByEnvironmentId?.get(environmentId))
  )
}

export function getReachableRuntimeEnvironmentIds(
  state: RuntimeEnvironmentStoreSyncState
): string[] {
  const ids: string[] = []
  for (const environmentId of state.runtimeStatusByEnvironmentId?.keys() ?? []) {
    if (isRuntimeHostStillInContact(state, environmentId)) {
      ids.push(environmentId)
    }
  }
  return ids
}

export function canSkipRuntimeEnvironmentStoreSync(
  state: RuntimeEnvironmentStoreSyncState,
  previousState: RuntimeEnvironmentStoreSyncState
): boolean {
  return (
    state.runtimeEnvironments === previousState.runtimeEnvironments &&
    state.runtimeStatusByEnvironmentId === previousState.runtimeStatusByEnvironmentId &&
    state.sshStateByEnvironment === previousState.sshStateByEnvironment &&
    state.relayedWslHosts === previousState.relayedWslHosts &&
    getActiveRuntimeEnvironmentId(state) === getActiveRuntimeEnvironmentId(previousState)
  )
}

export function buildRuntimeClientEventEnvironmentKey(environmentIds: string[]): string {
  return [...new Set(environmentIds)]
    .sort()
    .map(
      (environmentId) =>
        `${environmentId}:${getRuntimeEnvironmentConnectionGeneration(environmentId)}:${getEnvironmentSshStateGeneration(environmentId)}:${getRuntimeEnvironmentRevision(environmentId) ?? 'unknown'}`
    )
    .join('\u0000')
}

export function captureRuntimeEventAuthority(
  environmentId: string,
  sshGeneration = getEnvironmentSshStateGeneration(environmentId)
): () => boolean {
  const runtimeGeneration = getRuntimeEnvironmentConnectionGeneration(environmentId)
  const runtimeRevision = getRuntimeEnvironmentRevision(environmentId)
  return () =>
    sshGeneration === getEnvironmentSshStateGeneration(environmentId) &&
    runtimeGeneration === getRuntimeEnvironmentConnectionGeneration(environmentId) &&
    runtimeRevision === getRuntimeEnvironmentRevision(environmentId)
}

function getNewlyConnectedRuntimeEnvironmentIds(
  previous: readonly string[],
  next: readonly string[]
): string[] {
  const known = new Set(previous)
  return [...new Set(next)].filter((environmentId) => !known.has(environmentId))
}

function getNewlyDisconnectedRuntimeEnvironmentIds(
  previous: readonly string[],
  next: readonly string[]
): string[] {
  return getNewlyConnectedRuntimeEnvironmentIds(next, previous)
}

function runtimeEnvironmentSessionKey(environmentId: string): string {
  return `${getRuntimeEnvironmentConnectionGeneration(environmentId)}:${getRuntimeEnvironmentRevision(environmentId) ?? 'unknown'}`
}

function getRuntimeProjectRefreshEnvironmentIds(args: {
  previousDesired: readonly string[]
  nextDesired: readonly string[]
  previousReachable: readonly string[]
  nextReachable: readonly string[]
  previousReachableSessions: ReadonlyMap<string, string>
  nextReachableSessions: ReadonlyMap<string, string>
}): string[] {
  const sessionChanged = args.nextReachable.filter((environmentId) => {
    const previous = args.previousReachableSessions.get(environmentId)
    return previous !== undefined && previous !== args.nextReachableSessions.get(environmentId)
  })
  return [
    ...new Set([
      ...getNewlyConnectedRuntimeEnvironmentIds(args.previousDesired, args.nextDesired),
      ...getNewlyConnectedRuntimeEnvironmentIds(args.previousReachable, args.nextReachable),
      ...sessionChanged
    ])
  ]
}

type RuntimeEnvironmentStoreSyncSubscriberDeps = {
  initialDesiredEnvironmentIds: string[]
  initialReachableEnvironmentIds: string[]
  buildEnvironmentKey: (environmentIds: string[]) => string
  getDesiredEnvironmentIds: (state: RuntimeEnvironmentStoreSyncState) => string[]
  getReachableEnvironmentIds: (state: RuntimeEnvironmentStoreSyncState) => string[]
  requestProjectRefresh: (environmentId: string) => void
  markEnvironmentSshStateStale: (environmentId: string) => void
  sync: (recoveryEnvironmentIds?: readonly string[]) => void
}

export type RuntimeEnvironmentStoreSyncSubscriber = (
  state: RuntimeEnvironmentStoreSyncState,
  previousState: RuntimeEnvironmentStoreSyncState
) => void

/** Gate subscription scans first by relevant slice references, then effective key, to avoid enumerating hosts on unrelated writes. */
export function createRuntimeEnvironmentStoreSyncSubscriber(
  deps: RuntimeEnvironmentStoreSyncSubscriberDeps
): RuntimeEnvironmentStoreSyncSubscriber {
  let desiredEnvironmentIds = deps.initialDesiredEnvironmentIds
  let desiredEnvironmentKey = deps.buildEnvironmentKey(desiredEnvironmentIds)
  let reachableEnvironmentIds = deps.initialReachableEnvironmentIds
  let reachableEnvironmentKey = deps.buildEnvironmentKey(reachableEnvironmentIds)
  let reachableSessionKeys = new Map(
    reachableEnvironmentIds.map((id) => [id, runtimeEnvironmentSessionKey(id)])
  )
  let handlingStoreWrite = false

  return (state, previousState) => {
    // The outer pass incorporates synchronous SSH-stale publication; suppress re-entry so that transition syncs once.
    if (handlingStoreWrite || canSkipRuntimeEnvironmentStoreSync(state, previousState)) {
      return
    }

    handlingStoreWrite = true
    try {
      const nextDesiredEnvironmentIds = deps.getDesiredEnvironmentIds(state)
      const nextReachableEnvironmentIds = deps.getReachableEnvironmentIds(state)
      const nextReachableSessionKeys = new Map(
        nextReachableEnvironmentIds.map((id) => [id, runtimeEnvironmentSessionKey(id)])
      )
      const refreshEnvironmentIds = getRuntimeProjectRefreshEnvironmentIds({
        previousDesired: desiredEnvironmentIds,
        nextDesired: nextDesiredEnvironmentIds,
        previousReachable: reachableEnvironmentIds,
        nextReachable: nextReachableEnvironmentIds,
        previousReachableSessions: reachableSessionKeys,
        nextReachableSessions: nextReachableSessionKeys
      })
      const disconnectedEnvironmentIds = getNewlyDisconnectedRuntimeEnvironmentIds(
        reachableEnvironmentIds,
        nextReachableEnvironmentIds
      )

      desiredEnvironmentIds = nextDesiredEnvironmentIds
      reachableEnvironmentIds = nextReachableEnvironmentIds
      reachableSessionKeys = nextReachableSessionKeys
      for (const environmentId of refreshEnvironmentIds) {
        deps.requestProjectRefresh(environmentId)
      }
      for (const environmentId of disconnectedEnvironmentIds) {
        deps.markEnvironmentSshStateStale(environmentId)
      }

      // Capture SSH generation after disconnect invalidation advances it, in the same replacement sync.
      const nextDesiredEnvironmentKey = deps.buildEnvironmentKey(desiredEnvironmentIds)
      const nextReachableEnvironmentKey = deps.buildEnvironmentKey(reachableEnvironmentIds)
      if (
        nextDesiredEnvironmentKey === desiredEnvironmentKey &&
        nextReachableEnvironmentKey === reachableEnvironmentKey
      ) {
        return
      }
      desiredEnvironmentKey = nextDesiredEnvironmentKey
      reachableEnvironmentKey = nextReachableEnvironmentKey
      deps.sync(refreshEnvironmentIds)
    } finally {
      handlingStoreWrite = false
    }
  }
}

type RuntimeClientEventReplayInvalidationDeps = {
  getSshStateReference: () => RuntimeEnvironmentStoreSyncState['sshStateByEnvironment']
  refreshRuntimeStatus: () => void
  requestProjectRefresh: () => void
  markEnvironmentSshStateStale: () => void
  hydrateEnvironmentSshState: () => Promise<unknown>
  sync: () => void
}

/** Replay gaps advance SSH generation; tracked-bucket publication syncs via subscriber, while empty/already-stale buckets need explicit sync. */
export function invalidateRuntimeClientEventReplay(
  deps: RuntimeClientEventReplayInvalidationDeps
): void {
  // Re-probe after reconnect or the host can stay visually disconnected while RPCs/terminals work.
  deps.refreshRuntimeStatus()
  deps.requestProjectRefresh()
  const previousSshStateReference = deps.getSshStateReference()
  deps.markEnvironmentSshStateStale()
  if (deps.getSshStateReference() === previousSshStateReference) {
    deps.sync()
  }
  void deps.hydrateEnvironmentSshState().catch(() => {})
}
