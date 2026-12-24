import { useCallback, useSyncExternalStore } from 'react'
import { decodeAccountsSnapshot, type AccountsSnapshot } from '../accounts/accounts-snapshot'
import { subscribeAccountsSnapshots } from '../accounts/accounts-snapshot-stream'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

type Entry = {
  snapshot: AccountsSnapshot | null
  listeners: Set<() => void>
  stop: (() => void) | null
  stopTimer: ReturnType<typeof setTimeout> | null
}

// Tab switches unmount one composer and mount the next; a short grace keeps the stream open across them.
const STOP_GRACE_MS = 2_000

// One stream per client however many composers show usage; the last snapshot survives a pause.
const entries = new WeakMap<RpcClient, Entry>()

function entryFor(client: RpcClient): Entry {
  let entry = entries.get(client)
  if (!entry) {
    entry = { snapshot: null, listeners: new Set(), stop: null, stopTimer: null }
    entries.set(client, entry)
  }
  return entry
}

function startStream(client: RpcClient, entry: Entry): () => void {
  let stopped = false
  // A retained snapshot must not block a later list. Only a snapshot from this call's stream is newer.
  let sawStream = false
  let refreshSequence = 0
  let recovering = false
  let unsubscribe = () => {}
  const publish = (snapshot: AccountsSnapshot): void => {
    entry.snapshot = snapshot
    for (const listener of entry.listeners) {
      listener()
    }
  }
  const accept = (value: unknown): boolean => {
    let decoded: AccountsSnapshot
    try {
      decoded = decodeAccountsSnapshot(value)
    } catch {
      return false
    }
    publish(decoded)
    return true
  }
  const refreshFromList = (): void => {
    const sequence = ++refreshSequence
    void client.sendRequest('accounts.list').then(
      (res) => {
        if (!stopped && !sawStream && sequence === refreshSequence && res.ok) {
          accept(res.result)
        }
      },
      () => undefined
    )
  }
  // Delegate to the shared accounts stream decoder and fall back to accounts.list on error without dropping the last good snapshot.
  const subscribe = (): (() => void) =>
    subscribeAccountsSnapshots(client, {
      onSnapshot: (snapshot) => {
        recovering = false
        sawStream = true
        publish(snapshot)
      },
      onInvalidSnapshot: () => {
        if (recovering) {
          return
        }
        recovering = true
        sawStream = false
        refreshFromList()
        queueMicrotask(() => {
          if (!stopped && recovering) {
            unsubscribe()
            unsubscribe = subscribe()
          }
        })
      },
      onStreamError: () => {
        sawStream = false
        refreshFromList()
      }
    })
  unsubscribe = subscribe()
  // Hosts without the stream still answer the one-shot list; a streamed snapshot is never older.
  refreshFromList()
  return () => {
    stopped = true
    unsubscribe()
  }
}

export function readAccountsSnapshot(client: RpcClient): AccountsSnapshot | null {
  return entries.get(client)?.snapshot ?? null
}

export function subscribeAccountsSnapshot(client: RpcClient, listener: () => void): () => void {
  const entry = entryFor(client)
  entry.listeners.add(listener)
  if (entry.stopTimer !== null) {
    clearTimeout(entry.stopTimer)
    entry.stopTimer = null
  }
  entry.stop ??= startStream(client, entry)
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size > 0 || entry.stopTimer !== null) {
      return
    }
    entry.stopTimer = setTimeout(() => {
      entry.stopTimer = null
      if (entry.listeners.size === 0) {
        entry.stop?.()
        entry.stop = null
      }
    }, STOP_GRACE_MS)
  }
}

const NO_SUBSCRIPTION = (): (() => void) => () => undefined

/** The host's accounts snapshot, shared by every caller on the same client; null while unknown. */
export function useAccountsSnapshot(client: RpcClient | null): AccountsSnapshot | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      client ? subscribeAccountsSnapshot(client, listener) : NO_SUBSCRIPTION(),
    [client]
  )
  const read = useCallback(() => (client ? readAccountsSnapshot(client) : null), [client])
  return useSyncExternalStore(subscribe, read, read)
}
