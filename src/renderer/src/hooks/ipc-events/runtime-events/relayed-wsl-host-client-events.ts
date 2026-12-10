// A paired machine's own WSL host's client-event stream. Its status comes from that machine's
// host list, never from a probe of its own, and a stopped host is never asked: only its machine
// starts it.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { subscribeRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { relistRelayedWslHostAfterRefusal } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '../../../store/index'
import { emitPairedBotsStreamCameBack } from '@/lib/bot-host-listing'
import type {
  RuntimeEnvironmentStoreSyncState,
  RuntimeEnvironmentStoreSyncSubscriber
} from './runtime-environment-subscription-selection'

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
 * after a host's first catches up once with `catchUp` (its workspaces and bots read again). A relayed
 * host's columns are read only once its stream is open: the stream never wakes a stopped host, but
 * a column read would, and the host list saying it stopped can arrive after the stream is retried.
 * A refused opening may mean the host stopped since it was listed: the list is read again, once per
 * listing, so the stream is dropped instead of retried.
 */
export function createRelayedStreamFollower(
  catchUp: (environmentId: string) => void,
  readStatuses = (environmentId: string): void =>
    void useAppStore.getState().fetchHostWorkspaceStatuses(environmentId)
) {
  const opened = new Set<string>()
  return <T>(environmentId: string, open: () => Promise<T>): Promise<T> => {
    if (parseRelayedWslHostEnvironmentId(environmentId) === null) {
      readStatuses(environmentId)
      return open()
    }
    return open().then(
      (handle) => {
        if (opened.has(environmentId)) {
          catchUp(environmentId)
        } else {
          readStatuses(environmentId)
        }
        opened.add(environmentId)
        return handle
      },
      (error: unknown) => {
        void relistRelayedWslHostAfterRefusal(environmentId)
        throw error
      }
    )
  }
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
