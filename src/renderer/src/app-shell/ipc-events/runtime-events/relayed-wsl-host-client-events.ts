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
import { useAppStore } from '@/store/index'
import {
  hostAgentAvailabilityChanged,
  noteAgentLaunchRelayStream
} from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import { noteRelayedHostCatchUp } from '@/runtime/rpc/calls/runtime-rpc-background-read'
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
  relist: (pairedEnvironmentId: string) => unknown = refreshRelayedWslHostsFresh
): boolean {
  if (event.type !== 'relayHostsChanged') {
    return false
  }
  const machine = useAppStore
    .getState()
    .runtimeEnvironments?.find((environment) => environment.id === environmentId)
  if (machine && isRepairableWithAccessLink(machine)) {
    void relist(environmentId)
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
  hostAgentAvailabilityChanged(environmentId)
  requestProjectRefresh(environmentId)
  emitPairedBotsStreamCameBack(environmentId)
  useAppStore.getState().recheckAgentCliUpdates({ kind: 'environment', environmentId })
}

/** A followed stream's first `ready`, its replay notice, and its close, which ends it. An error does
 *  not: a stream outlives its errors (preload's runtime-environment-subscriptions.ts). */
export type FollowedStream = { onReady: () => void; onClose: () => void; onReplay: () => void }
type StreamHandle = { unsubscribe: () => void }

/**
 * Opens each host's client-event stream and reads its workspace columns. A relayed stream ends
 * rather than replays, so what changed between one stream and the next was never sent: each stream
 * after a host's first catches up once with `catchUp` (its workspaces and bots read again). A
 * relayed host is read only once its stream is admitted (its first `ready`): the opening resolves
 * when it is sent, and a machine that stopped the host idle refuses it later with ok:false. The
 * stream never wakes a stopped host; those reads would. A refused opening may mean the host stopped
 * since it was listed: the list is read again, once per listing, so the stream is dropped instead of
 * retried. `afterAdmission` holds any other read of a relayed host (a newly listed host's project
 * refresh) until its current stream is admitted: before that, the read is untagged and may wake the
 * host. Admission lasts only as long as that stream (until it closes, is unsubscribed or replaced): a
 * host that idled while its machine was away is not awake just because an earlier stream was.
 */
export function createRelayedStreamFollower(
  catchUp: (environmentId: string) => void,
  readStatuses = (environmentId: string): void =>
    void useAppStore.getState().fetchHostWorkspaceStatuses(environmentId)
) {
  /** Hosts with a stream admitted before, so the next admitted stream catches up. */
  const everAdmitted = new Set<string>()
  /** Non-relayed hosts whose stream reached `ready` before, so a fresh post-close stream catches up. */
  const everReadyNonRelayed = new Set<string>()
  const currentNonRelayed = new Map<string, { ready: boolean; replayHandled: boolean }>()
  /** Each relayed host's current stream, and whether that stream is admitted. */
  const current = new Map<string, { admitted: boolean }>()
  const held = new Map<string, () => void>()
  const follow = (
    environmentId: string,
    { onError, onClose }: { onError: (error: unknown) => void; onClose: () => void },
    open: (stream: FollowedStream, onError: (error: unknown) => void) => Promise<StreamHandle>
  ): Promise<StreamHandle> => {
    if (parseRelayedWslHostEnvironmentId(environmentId) === null) {
      readStatuses(environmentId)
      const stream = { ready: false, replayHandled: false }
      currentNonRelayed.set(environmentId, stream)
      const end = (): void => {
        if (currentNonRelayed.get(environmentId) === stream) {
          currentNonRelayed.delete(environmentId)
        }
      }
      const followed: FollowedStream = {
        onReplay: () => {
          if (currentNonRelayed.get(environmentId) === stream) {
            stream.replayHandled = true
          }
        },
        onReady: () => {
          if (currentNonRelayed.get(environmentId) !== stream) {
            return
          }
          const replayHandled = stream.replayHandled
          stream.replayHandled = false
          if (stream.ready) {
            return
          }
          stream.ready = true
          const hadReadyBefore = everReadyNonRelayed.has(environmentId)
          everReadyNonRelayed.add(environmentId)
          if (hadReadyBefore && !replayHandled) {
            catchUp(environmentId)
          }
        },
        onClose: () => {
          end()
          onClose()
        }
      }
      return open(followed, onError).then(
        (handle) => ({
          unsubscribe: () => {
            end()
            handle.unsubscribe()
          }
        }),
        (error: unknown) => {
          end()
          throw error
        }
      )
    }
    const stream = { admitted: false }
    noteAgentLaunchRelayStream(environmentId, 'closed')
    current.set(environmentId, stream)
    const end = (): void => {
      if (current.get(environmentId) === stream) {
        current.delete(environmentId)
        noteAgentLaunchRelayStream(environmentId, 'closed')
      }
    }
    const onReady = (): void => {
      if (stream.admitted || current.get(environmentId) !== stream) {
        return
      }
      stream.admitted = true
      // The reads below are this window's own, not a person's: tagged background.
      noteRelayedHostCatchUp(environmentId)
      const resumed = everAdmitted.has(environmentId)
      noteAgentLaunchRelayStream(environmentId, resumed ? 'resumed' : 'first')
      if (resumed) {
        catchUp(environmentId)
      } else {
        readStatuses(environmentId)
      }
      everAdmitted.add(environmentId)
      const read = held.get(environmentId)
      held.delete(environmentId)
      read?.()
    }
    const followed: FollowedStream = {
      onReplay: () => {},
      onReady,
      onClose: () => {
        end()
        onClose()
      }
    }
    return open(followed, withRelayedStreamErrorRelist(environmentId, onError)).then(
      // Retiring a stream drops its callbacks without a close, so unsubscribing ends it too.
      (handle) => ({
        unsubscribe: () => {
          end()
          handle.unsubscribe()
        }
      }),
      (error: unknown) => {
        end()
        void relistRelayedWslHostAfterRefusal(environmentId)
        throw error
      }
    )
  }
  /** Runs `read` now, or for a relayed host whose current stream is not admitted, once it is
   *  (latest wins). */
  const afterAdmission = (environmentId: string, read: () => void): void => {
    if (
      parseRelayedWslHostEnvironmentId(environmentId) === null ||
      current.get(environmentId)?.admitted === true
    ) {
      read()
    } else {
      held.set(environmentId, read)
    }
  }
  /** Whether a directly paired host's current stream has opened. */
  const isReady = (environmentId: string): boolean =>
    currentNonRelayed.get(environmentId)?.ready === true
  const dispose = (environmentId: string): void => {
    everReadyNonRelayed.delete(environmentId)
    currentNonRelayed.delete(environmentId)
  }
  return Object.assign(follow, { afterAdmission, dispose, isReady })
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
