import { durableDraftRowKey } from '../../../drafts/durable-draft-rows'
import { encodeDeviceStoreValue } from '../../../device-store/device-store-value-codec'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

type Outcome = ReturnType<typeof createOutcome>
const pages = new WeakMap<PageDeviceStore, Map<string, Outcome>>()

// The shell binds the durable table to the paired host, independent of a page or RPC client.
export function mobileMcpAppOutcome(
  { sessionId }: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined
) {
  const key = durableDraftRowKey('mcp-outcome', '', JSON.stringify([sessionId, itemId, viewId]))
  const store = readPageDeviceStore()
  if (!store) {
    return createOutcome(null, key)
  }
  const entries = pages.get(store) ?? new Map<string, Outcome>()
  pages.set(store, entries)
  const saved = entries.get(key) ?? createOutcome(store, key)
  entries.set(key, saved)
  return saved
}

function createOutcome(store: PageDeviceStore | null, key: string) {
  const listeners = new Set<() => void>()
  let pending: symbol | undefined
  let marker: string | null = null
  let lostReply = false
  let active = 0
  let chain = Promise.resolve()
  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = chain.then(run)
    chain = next.then(
      () => {},
      () => {}
    )
    return next
  }
  function publish(token?: symbol) {
    pending = token
    for (const listener of listeners) {
      listener()
    }
  }
  async function restore() {
    const read = await store?.read('draft', [key])
    if (read?.status !== 'ok' || read.values[0] === undefined) {
      return false
    }
    const saved = read.values[0]
    if (saved !== marker) {
      marker = saved
      if (saved !== null || !lostReply) {
        publish(saved === null ? undefined : Symbol())
      }
    }
    return true
  }
  async function clear() {
    // A late reply or acknowledgement must not erase a newer page's warning.
    const expected = marker
    if (!(await restore())) {
      return false
    }
    if (!expected || marker !== expected) {
      return marker === null
    }
    const reply = await store
      ?.write('draft', [{ key, value: null, expectedValue: expected }])
      .catch(() => undefined)
    if (!reply?.written) {
      // The shell may have deleted the marker before its reply was lost.
      return (await restore()) && marker === null
    }
    marker = null
    publish()
    return true
  }
  return {
    snapshot: () => pending,
    subscribe(listener: () => void) {
      listeners.add(listener)
      void serialize(restore).catch(() => {})
      return () => {
        listeners.delete(listener)
      }
    },
    // One durable marker covers overlapping calls until every reply is known.
    begin: () =>
      serialize(async () => {
        if (!(await restore())) {
          return 'unavailable' as const
        }
        if (pending) {
          return 'unknown' as const
        }
        if (!active || marker === null) {
          const value = encodeDeviceStoreValue(randomV4Uuid())
          if (!(await store?.write('draft', [{ key, value, expectedValue: null }]))?.written) {
            await restore()
            return pending ? ('unknown' as const) : ('unavailable' as const)
          }
          marker = value
        }
        active++
        return 'started' as const
      }),
    finish: (unknown: boolean) =>
      serialize(async () => {
        active--
        if (unknown) {
          lostReply = true
          publish(Symbol())
          // Restore a deleted marker without replacing a later call's marker.
          const value = encodeDeviceStoreValue(randomV4Uuid())
          const reply = await store
            ?.write('draft', [{ key, value, expectedValue: null }])
            .catch(() => undefined)
          if (reply?.written) {
            marker = value
          }
        } else if (!active && !pending) {
          const cleared = await clear().catch(() => false)
          if (!cleared && marker !== null && !pending) {
            publish(Symbol())
          }
        }
      }),
    acknowledge: (token: symbol) =>
      serialize(async () => {
        if (pending === token && !active && (await clear())) {
          lostReply = false
          if (pending) {
            publish()
          }
        }
      })
  }
}
