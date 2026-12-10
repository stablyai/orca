// A paired machine's own WSL host's client-event stream. Its status comes from that machine's
// host list, never from a probe of its own, and a stopped host is never asked: only its machine
// starts it.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { subscribeRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  refreshRelayedWslHosts,
  relistRelayedWslHostAfterRefusal
} from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '../../../store/index'
import type {
  RuntimeEnvironmentStoreSyncState,
  RuntimeEnvironmentStoreSyncSubscriber
} from './runtime-environment-subscription-selection'

function isRelayedWslHostStream(environmentId: string): boolean {
  return parseRelayedWslHostEnvironmentId(environmentId) !== null
}

/** After a replay gap: a relayed host's status is re-read with its machine's list; any other
 *  host is probed again unless its transport already says how it is. */
export function refreshStreamHostStatus(environmentId: string): void {
  if (isRelayedWslHostStream(environmentId)) {
    void refreshRelayedWslHosts()
    return
  }
  const snapshot = readRuntimeStatuses().get(environmentId)?.snapshot
  if (!snapshot || snapshot.transport === 'unknown') {
    void useAppStore.getState().refreshRuntimeEnvironmentStatus(environmentId)
  }
}

/** A relayed stream its machine refused may mean the host stopped since it was listed: the list
 *  is read again, once per listing, so the stream is dropped instead of retried. */
export function relistOnRelayedStreamRefusal<T>(
  environmentId: string,
  subscription: Promise<T>
): Promise<T> {
  return subscription.catch((error: unknown) => {
    if (isRelayedWslHostStream(environmentId)) {
      void relistRelayedWslHostAfterRefusal(environmentId)
    }
    throw error
  })
}

/** A relayed stream's ok:false response or transport error also means the host may have stopped
 *  since it was listed; re-read once per listing so the stream is dropped instead of retried. */
export function relistOnRelayedStreamError(environmentId: string, error: unknown): void {
  if (
    isRelayedWslHostStream(environmentId) &&
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    void relistRelayedWslHostAfterRefusal(environmentId)
  }
}

export function withRelayedStreamErrorRelist(
  environmentId: string,
  onError: (error: unknown) => void
): (error: unknown) => void {
  return (error) => {
    relistOnRelayedStreamError(environmentId, error)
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
