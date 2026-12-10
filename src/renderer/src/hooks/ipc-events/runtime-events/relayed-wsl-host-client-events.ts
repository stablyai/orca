// A paired machine's own WSL host's client-event stream. Its status comes from that machine's
// host list, never from a probe of its own, and a stopped host is never asked: only its machine
// starts it.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { subscribeRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  refreshRelayedWslHostsFresh,
  relistRelayedWslHostAfterRefusal
} from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { isRepairableWithAccessLink } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '../../../store/index'
import { emitPairedBotsStreamCameBack } from '@/lib/bot-host-listing'
import type {
  RuntimeEnvironmentStoreSyncState,
  RuntimeEnvironmentStoreSyncSubscriber
} from './runtime-environment-subscription-selection'

/** A paired machine says its relay host list changed (a WSL host started, stopped or slept): read
 *  it again, or every surface keeps the list it read at launch. The list read asks the machines
 *  only; the status reads that follow it go to hosts listed awake, tagged background, so a
 *  machine that honours the tag never wakes an idle-stopped host for them. Concurrent notices
 *  share one read plus one trailing. Only a machine the user paired relays WSL hosts. */
export function relistOnRelayHostsChanged(
  environmentId: string,
  event: RuntimeClientEvent,
  relist: () => unknown = refreshRelayedWslHostsFresh
): boolean {
  if (event.type !== 'relayHostsChanged') {
    return false
  }
  const machine = useAppStore
    .getState()
    .runtimeEnvironments?.find((environment) => environment.id === environmentId)
  if (machine && isRepairableWithAccessLink(machine)) {
    void relist()
  }
  return true
}

/** After a replay gap the host is probed again, unless its transport already says how it is. A
 *  relayed stream never replays: it ends, and its next stream catches up (below). */
export function refreshStreamHostStatus(environmentId: string): void {
  const snapshot = readRuntimeStatuses().get(environmentId)?.snapshot
  if (!snapshot || snapshot.transport === 'unknown') {
    void useAppStore.getState().refreshRuntimeEnvironmentStatus(environmentId)
  }
}

/** Changes during an outage were lost, not queued: reads from before prove nothing now. */
export function catchUpHostAfterGap(
  environmentId: string,
  requestProjectRefresh: (environmentId: string) => void
): void {
  requestProjectRefresh(environmentId)
  emitPairedBotsStreamCameBack(environmentId)
  useAppStore.getState().recheckAgentCliUpdates({ kind: 'environment', environmentId })
}

/**
 * Opens each host's client-event stream and reads its workspace columns. A relayed stream ends
 * rather than replays, so what changed between one stream and the next was never sent: each stream
 * after a host's first catches up once with `catchUp` (its workspaces and bots read again). A
 * relayed host is read only once its stream is admitted (its first `ready`): the opening resolves
 * when it is sent, and a machine that stopped the host idle refuses it later with ok:false. The
 * stream never wakes a stopped host; those reads would. A refused opening may mean the host stopped
 * since it was listed: the list is read again, once per listing, so the stream is dropped instead of
 * retried. `afterAdmission` holds any other read of a relayed host (a newly listed host's project
 * refresh) until that first `ready`: before it, the read is untagged and may wake the host.
 */
export function createRelayedStreamFollower(
  catchUp: (environmentId: string) => void,
  readStatuses = (environmentId: string): void =>
    void useAppStore.getState().fetchHostWorkspaceStatuses(environmentId)
) {
  const admitted = new Set<string>()
  const held = new Map<string, () => void>()
  const follow = <T>(
    environmentId: string,
    open: (onReady: () => void) => Promise<T>
  ): Promise<T> => {
    if (parseRelayedWslHostEnvironmentId(environmentId) === null) {
      readStatuses(environmentId)
      return open(() => {})
    }
    let ready = false
    const onReady = (): void => {
      if (ready) {
        return
      }
      ready = true
      if (admitted.has(environmentId)) {
        catchUp(environmentId)
      } else {
        readStatuses(environmentId)
      }
      admitted.add(environmentId)
      const read = held.get(environmentId)
      held.delete(environmentId)
      read?.()
    }
    return open(onReady).catch((error: unknown) => {
      void relistRelayedWslHostAfterRefusal(environmentId)
      throw error
    })
  }
  /** Runs `read` now, or for a relayed host not yet admitted, once its stream is (latest wins). */
  const afterAdmission = (environmentId: string, read: () => void): void => {
    if (parseRelayedWslHostEnvironmentId(environmentId) === null || admitted.has(environmentId)) {
      read()
    } else {
      held.set(environmentId, read)
    }
  }
  return Object.assign(follow, { afterAdmission })
}

/** A relayed stream's ok:false response or transport error also means the host may have stopped
 *  since it was listed; re-read once per listing so the stream is dropped instead of retried. */
export function withRelayedStreamErrorRelist(
  environmentId: string,
  onError: (error: unknown) => void
): (error: unknown) => void {
  return (error) => {
    if (
      parseRelayedWslHostEnvironmentId(environmentId) !== null &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string'
    ) {
      void relistRelayedWslHostAfterRefusal(environmentId)
    }
    onError(error)
  }
}

/** Each new host list reconciles the streams: the list is not store state, so no store write does. */
export function syncStreamsOnRelayedWslHostLists(
  readSyncState: () => RuntimeEnvironmentStoreSyncState,
  handle: RuntimeEnvironmentStoreSyncSubscriber
): () => void {
  return subscribeRelayedWslHosts(() => {
    const state = readSyncState()
    handle(state, { ...state, relayedWslHosts: undefined })
  })
}
