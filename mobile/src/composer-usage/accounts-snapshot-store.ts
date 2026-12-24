import { useCallback, useSyncExternalStore } from 'react'
import { decodeAccountsSnapshot, type AccountsSnapshot } from '../accounts/accounts-snapshot'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

type AccountsSnapshotClient = Pick<RpcClient, 'subscribe' | 'sendRequest'>

type Entry = {
  snapshot: AccountsSnapshot | null
  listeners: Set<() => void>
  stop: (() => void) | null
  stopTimer: ReturnType<typeof setTimeout> | null
}

// Tab switches unmount one composer and mount the next; a short grace keeps the stream open across them.
const STOP_GRACE_MS = 2_000

// One stream per client however many composers show usage; the last snapshot survives a pause.
const entries = new WeakMap<AccountsSnapshotClient, Entry>()

function entryFor(client: AccountsSnapshotClient): Entry {
  let entry = entries.get(client)
  if (!entry) {
    entry = { snapshot: null, listeners: new Set(), stop: null, stopTimer: null }
    entries.set(client, entry)
  }
  return entry
}

function startStream(client: AccountsSnapshotClient, entry: Entry): () => void {
  let stopped = false
  let streamDelivered = false
  const notify = (): void => {
    for (const listener of entry.listeners) {
      listener()
    }
  }
  const accept = (value: unknown): void => {
    try {
      entry.snapshot = decodeAccountsSnapshot(value)
    } catch {
      return
    }
    notify()
  }
  const unsubscribe = client.subscribe('accounts.subscribe', null, (payload) => {
    if (!payload || typeof payload !== 'object' || !('type' in payload)) {
      return
    }
    if ((payload.type === 'ready' || payload.type === 'snapshot') && 'snapshot' in payload) {
      streamDelivered = true
      accept(payload.snapshot)
    } else if (payload.type === 'usageDelta' && 'rateLimits' in payload && entry.snapshot) {
      streamDelivered = true
      accept({
        ...entry.snapshot,
        rateLimits: payload.rateLimits,
        ...('usageRevision' in payload ? { usageRevision: payload.usageRevision } : {})
      })
    }
  })
  // Hosts without the stream still answer the one-shot list; a streamed snapshot is never older.
  void client.sendRequest('accounts.list').then(
    (res) => {
      if (!stopped && !streamDelivered && res.ok) {
        accept(res.result)
      }
    },
    () => undefined
  )
  return () => {
    stopped = true
    unsubscribe()
  }
}

export function subscribeAccountsSnapshot(
  client: AccountsSnapshotClient,
  listener: () => void
): () => void {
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
export function useAccountsSnapshot(
  client: AccountsSnapshotClient | null
): AccountsSnapshot | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      client ? subscribeAccountsSnapshot(client, listener) : NO_SUBSCRIPTION(),
    [client]
  )
  const read = useCallback(
    () => (client ? (entries.get(client)?.snapshot ?? null) : null),
    [client]
  )
  return useSyncExternalStore(subscribe, read, read)
}
