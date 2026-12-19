import { encodeDeviceStoreValue } from '../../../device-store/device-store-value-codec'
import {
  outcomeRows,
  readOutcomeRows,
  readWarning,
  type Warning
} from './mobile-native-chat-mcp-app-warning'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

type Confirmation = boolean | { receipt: string; tool?: string; notDispatched?: boolean }
type Outcome = ReturnType<typeof createOutcome>
const pages = new WeakMap<PageDeviceStore, Map<string, Outcome>>()

// The shell binds the durable table to the paired host, independent of a page or RPC client.
export function mobileMcpAppOutcome(
  { sessionId, legacyRow }: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined
) {
  const { key, priorKey } = outcomeRows(sessionId, itemId, viewId, legacyRow)
  const store = readPageDeviceStore()
  if (!store) {
    return createOutcome(null, key, priorKey)
  }
  const entries = pages.get(store) ?? new Map<string, Outcome>()
  pages.set(store, entries)
  const saved = entries.get(key) ?? createOutcome(store, key, priorKey)
  entries.set(key, saved)
  return saved
}

function createOutcome(store: PageDeviceStore | null, key: string, priorKey?: string) {
  let prior: string | null = null
  const listeners = new Set<() => void>()
  let pending: Warning | undefined
  let marker: string | null = null
  let lostReply = false
  let active: { marker: string; attemptId: string; contended?: boolean } | null = null
  let unsettled: string | null = null
  let chain: Promise<unknown> = Promise.resolve()
  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = chain.then(() => run())
    chain = next.catch(() => {})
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
  async function restore(checkPrior = prior !== null) {
    if (active) {
      return true
    }
    const read = await readOutcomeRows(store, key, checkPrior && !lostReply ? priorKey : undefined)
    if (!read) {
      return false
    }
    if (read.saved !== marker || read.prior !== prior) {
      marker = read.saved
      prior = read.prior
      if (marker !== null || !lostReply) {
        // An old unscoped warning cannot authorize a receipt on this generation.
        publish(
          marker !== null
            ? readWarning(marker)
            : prior !== null
              ? { tool: readWarning(prior).tool }
              : undefined
        )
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
  async function replaceWarning(expectedValue: string | null, notice: Warning) {
    if (expectedValue === null) {
      // Another page removed the durable marker. Keep the checked receipt available locally.
      if ((await restore()) && marker === null && lostReply) {
        publish(notice)
      }
      return
    }
    const value = encodeDeviceStoreValue({ id: randomV4Uuid(), ...notice })
    if (expectedValue === unsettled) {
      await settle(expectedValue, value)
    }
    // A failed settlement may already have released the shell's claim.
    const changed =
      (await restore()) &&
      marker === expectedValue &&
      (await store?.write('draft', [{ key, value, expectedValue }]).catch(() => undefined))?.written
    if (changed) {
      marker = value
      unsettled = null
      publish(notice)
    } else {
      await restore()
    }
  }
  async function clearConfirmed(expected: string | null, tries: number) {
    for (let i = 0; i < tries && marker === expected; i++) {
      if (await clear().catch(() => false)) {
        lostReply = false
        if (pending) {
          publish()
        }
        return
      }
    }
    if (marker === expected && expected) {
      const cleanup = { cleanup: true }
      await replaceWarning(expected, cleanup).catch(() => {})
      if (marker === expected) {
        publish(cleanup)
      }
    }
  }
  return {
    busy: () => active?.contended === true,
    attemptId: () => active?.attemptId,
    snapshot: () => pending,
    subscribe(listener: () => void) {
      listeners.add(listener)
      void serialize(() => restore(true)).catch(() => {})
      return () => {
        listeners.delete(listener)
      }
    },
    begin: (tool?: string) =>
      serialize(async () => {
        if (active) {
          active.contended = true
          publish(pending)
          return 'busy' as const
        }
        if (!(await restore(true))) {
          return 'unavailable' as const
        }
        if (pending) {
          return 'unknown' as const
        }
        if (unsettled) {
          await settle(unsettled, null)
        }
        // The host might refuse this attempt because a different tool needs checking.
        const attemptId = randomV4Uuid()
        const value = encodeDeviceStoreValue({ attemptId, tool })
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
        active = { marker: value, attemptId }
        unsettled = null
        return 'started' as const
      }),
    finish: (notice?: Warning, confirmDelivery?: () => Promise<Confirmation>) =>
      serialize(async () => {
        if (!active) {
          return
        }
        // A follow-up call must wait for the receipt and the conditional write together.
        if (confirmDelivery) {
          const confirmed = await confirmDelivery().catch(() => false)
          if (confirmed) {
            notice = confirmed === true ? undefined : confirmed
          }
        }
        const { marker: expectedValue, attemptId } = active
        active = null
        publish(pending)
        if (notice && !notice.receipt) {
          notice = { ...notice, attemptId }
        }
        // A lost reply gets a fresh warning. An acknowledgement made before settlement is stale.
        const value = notice ? encodeDeviceStoreValue({ id: randomV4Uuid(), ...notice }) : null
        if (await settle(expectedValue, value)) {
          marker = value
        } else {
          await restore().catch(() => false)
        }
        // When the bridge never received the settlement, the original claim is still held.
        const missing = marker === expectedValue || marker === null
        if (notice && missing && (await settle(expectedValue, value))) {
          marker = value
        }
        if (!notice && marker === expectedValue) {
          await clearConfirmed(expectedValue, 1)
          return
        }
        if (notice && (marker === null || marker === expectedValue || marker === value)) {
          lostReply = true
          if (marker !== null && marker !== value && value) {
            // A failed settlement may release the claim but leave its original hold on disk.
            const saved = await store
              ?.write('draft', [{ key, value, expectedValue: marker }])
              .catch(() => undefined)
            if (saved?.written) {
              marker = value
              unsettled = null
            } else {
              await restore().catch(() => false)
              if (marker !== null && marker !== expectedValue && marker !== value) {
                return
              }
            }
          }
          publish(notice)
        } else if (marker !== null && !pending) {
          publish(readWarning(marker))
        }
      }),
    recover: (
      token: Warning,
      inspect: () => Promise<Warning | null | undefined>,
      checked = false
    ) =>
      serialize(async () => {
        if (active || token.receipt || token.cleanup || !(await restore()) || token !== pending) {
          return false
        }
        if (prior !== null) {
          return checked
        }
        const expectedValue = marker
        const notice = await inspect()
        if (!(await restore()) || marker !== expectedValue || token !== pending) {
          return false
        }
        if (!notice?.receipt) {
          return notice === null
        }
        // A view or tool name alone cannot identify a call, including on older hosts.
        if (!checked && (!token.attemptId || token.attemptId !== notice.attemptId)) {
          return false
        }
        await replaceWarning(expectedValue, notice)
        return false
      }),
    acknowledge: (token: Warning, send: (receipt: string) => Promise<Confirmation>) =>
      serialize(async () => {
        if (active || !(await restore()) || token !== pending) {
          return
        }
        if (priorKey && prior !== null) {
          await store
            ?.write('draft', [{ key: priorKey, value: null, expectedValue: prior }])
            .catch(() => undefined)
          await restore()
          return
        }
        if (token.receipt) {
          const expected = marker
          const response = await send(token.receipt)
          if (response !== true) {
            if (response && response.receipt !== token.receipt) {
              await replaceWarning(expected, response)
            }
            return
          }
          await clearConfirmed(expected, 2)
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
