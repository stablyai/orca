import * as z from 'zod'
import { durableDraftRowKey } from '../../../drafts/durable-draft-rows'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../../device-store/device-store-value-codec'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

const warning = z.object({
  tool: z.string().max(512).optional(),
  receipt: z.string().uuid().optional(),
  delivered: z.boolean().optional()
})
type Warning = z.infer<typeof warning>

function readWarning(value: string): Warning {
  // Earlier releases stored only a nonce. Keep that warning until explicitly cleared.
  return warning.safeParse(decodeDeviceStoreValue(value)).data ?? {}
}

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
  let pending: Warning | undefined
  let marker: string | null = null
  let lostReply = false
  let active: string | null = null
  let unsettled: string | null = null
  let chain = Promise.resolve()
  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = chain.then(run)
    chain = next.then(
      () => {},
      () => {}
    )
    return next
  }
  function publish(token?: Warning) {
    pending = token
    for (const listener of listeners) {
      listener()
    }
  }
  async function settle(expectedValue: string, value: string | null) {
    const reply = await store
      ?.write('draft', [{ key, value, expectedValue, claim: 'settle' }])
      .catch(() => undefined)
    unsettled = reply?.written ? null : expectedValue
    return reply?.written
  }
  async function restore() {
    if (active) {
      return true
    }
    const read = await store?.read('draft', [key])
    if (read?.status !== 'ok' || read.values[0] === undefined) {
      return false
    }
    const saved = read.values[0]
    if (saved !== marker) {
      marker = saved
      if (saved !== null || !lostReply) {
        publish(saved === null ? undefined : readWarning(saved))
      }
    }
    return true
  }
  async function clear() {
    // A late reply or acknowledgement must not erase a newer page's warning.
    const expected = marker
    if (unsettled && unsettled === expected) {
      await settle(unsettled, null)
    }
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
    begin: (tool?: string) =>
      serialize(async () => {
        if (active) {
          return 'busy' as const
        }
        if (!(await restore())) {
          return 'unavailable' as const
        }
        if (pending) {
          return 'unknown' as const
        }
        if (unsettled) {
          await settle(unsettled, null)
        }
        // The host might refuse this attempt because a different tool needs checking.
        const value = encodeDeviceStoreValue({ id: randomV4Uuid(), attempted: tool })
        const reply = await store
          ?.write('draft', [{ key, value, expectedValue: null, claim: 'hold' }])
          .catch(() => undefined)
        if (!reply?.written) {
          // A missing reply may have left a claim, but no tool was dispatched.
          await settle(value, null)
          await restore()
          return pending ? ('unknown' as const) : ('unavailable' as const)
        }
        marker = value
        active = value
        unsettled = null
        return 'started' as const
      }),
    finish: (notice?: Warning, confirmDelivery?: () => Promise<boolean>) =>
      serialize(async () => {
        if (!active) {
          return
        }
        // A follow-up call must wait for the receipt and the conditional write together.
        if (confirmDelivery && (await confirmDelivery().catch(() => false))) {
          notice = undefined
        }
        const expectedValue = active
        active = null
        // A lost reply gets a fresh warning. An acknowledgement made before settlement is stale.
        const value = notice ? encodeDeviceStoreValue({ id: randomV4Uuid(), ...notice }) : null
        if (await settle(expectedValue, value)) {
          marker = value
        } else {
          await restore().catch(() => false)
        }
        if (notice && (marker === null || marker === expectedValue || marker === value)) {
          lostReply = true
          if (marker === null && value) {
            const saved = await store
              ?.write('draft', [{ key, value, expectedValue: null }])
              .catch(() => undefined)
            if (saved?.written) {
              marker = value
            }
          }
          publish(notice)
        } else if (marker !== null && !pending) {
          publish(readWarning(marker))
        }
      }),
    recover: (token: Warning, inspect: () => Promise<Warning | null | undefined>) =>
      serialize(async () => {
        if (active || token.receipt || !(await restore()) || token !== pending) {
          return false
        }
        const expectedValue = marker
        const notice = await inspect()
        if (!(await restore()) || marker !== expectedValue || token !== pending) {
          return false
        }
        if (!notice?.receipt) {
          return notice === null
        }
        const value = encodeDeviceStoreValue({ id: randomV4Uuid(), ...notice })
        const written =
          expectedValue && expectedValue === unsettled
            ? await settle(expectedValue, value)
            : (await store?.write('draft', [{ key, value, expectedValue }]).catch(() => undefined))
                ?.written
        if (!written) {
          // Another page may still own the claim. Only trust what the shell actually stored.
          await restore()
          return false
        }
        marker = value
        publish(notice)
        return false
      }),
    acknowledge: (token: Warning, send: (receipt: string) => Promise<boolean>) =>
      serialize(async () => {
        if (active || !(await restore()) || token !== pending) {
          return
        }
        if (token.receipt && !(await send(token.receipt))) {
          return
        }
        if (await clear()) {
          lostReply = false
          if (pending) {
            publish()
          }
        }
      })
  }
}
