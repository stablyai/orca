import { isOutcome, validOutcomeWrite } from '../../device-store/device-store-outcomes'
import type { DeviceStore } from '../../device-store/device-store-contract'
import { DEVICE_STORE_MAX_VALUE_LENGTH } from '../../device-store/device-store-value-codec'
import {
  BRIDGE_STORE_READ_REPLY_BUDGET_CHARS,
  storeParamsSchema,
  type BridgeStoreReadResult,
  type BridgeStoreWriteResult
} from '../bridge/native-capabilities/bridge-store-verb'

type Store = Pick<DeviceStore, 'read' | 'write'>
type Claim = { value: string; release: () => void }
const heldRows = new WeakMap<Store, Map<string, Claim>>()

// A document can outlive a bridge rebuild. Closing it leaves its durable warnings intact.
export function createDeviceStorePage() {
  const claims = new Set<Claim>()
  return {
    claims,
    close() {
      for (const claim of claims) {
        claim.release()
      }
    }
  }
}

// The host comes from the shell screen, never from params: it is the only fence between hosts' values.
export async function serveDeviceStoreVerb(
  store: Store,
  hostId: string,
  params: unknown,
  page: ReturnType<typeof createDeviceStorePage>
): Promise<BridgeStoreReadResult | BridgeStoreWriteResult> {
  const call = storeParamsSchema.parse(params)
  if (call.action === 'write') {
    const rows = heldRows.get(store) ?? new Map<string, Claim>()
    const id = (key: string) => JSON.stringify([hostId, call.table, key])
    const refused = { written: false, refusal: 'unavailable' } as const
    const op = call.ops[0]!
    if (call.ops.some((entry) => entry.claim || isOutcome(call.table, entry.key))) {
      if (call.ops.length !== 1 || !isOutcome(call.table, op.key) || !validOutcomeWrite(op)) {
        return refused
      }
      const key = id(op.key)
      const current = rows.get(key)
      if (current) {
        if (
          op.claim !== 'settle' ||
          !page.claims.has(current) ||
          op.expectedValue !== current.value
        ) {
          return refused
        }
        // Only the sender may restore a missing marker, never overwrite a newer one.
        try {
          const reply = await store.write(hostId, call.table, call.ops)
          if (reply.written || op.value === null || rows.get(key) !== current) {
            return reply
          }
          return await store.write(hostId, call.table, [{ ...op, expectedValue: null }])
        } finally {
          current.release()
        }
      } else if (op.claim === 'hold') {
        if (!op.value || op.expectedValue !== null) {
          return refused
        }
        const claim: Claim = {
          value: op.value,
          release() {
            if (rows.get(key) === claim) {
              rows.delete(key)
            }
            page.claims.delete(claim)
          }
        }
        heldRows.set(store, rows)
        rows.set(key, claim)
        page.claims.add(claim)
        try {
          const reply = await store.write(hostId, call.table, call.ops)
          if (!reply.written || rows.get(key) !== claim) {
            claim.release()
            return refused
          }
          return reply
        } catch (error) {
          claim.release()
          throw error
        }
      } else if (op.claim === 'settle') {
        return refused
      }
    }
    return store.write(hostId, call.table, call.ops)
  }
  // Reads only as many keys as are sure to fit the reply budget, so no value is decrypted and then dropped;
  // the rest go back as deferred for the page to read again. Values are base64, so characters are reply bytes.
  const values: (string | null)[] = []
  let filled = 0
  while (values.length < call.keys.length) {
    const room = Math.floor(
      (BRIDGE_STORE_READ_REPLY_BUDGET_CHARS - filled) / DEVICE_STORE_MAX_VALUE_LENGTH
    )
    if (room === 0) {
      break
    }
    const read = await store.read(
      hostId,
      call.table,
      call.keys.slice(values.length, values.length + room)
    )
    if (read.status === 'unavailable') {
      return { refusal: 'unavailable' }
    }
    for (const value of read.values) {
      filled += value?.length ?? 0
      values.push(value)
    }
  }
  const deferred = call.keys.slice(values.length).map((_key, at) => values.length + at)
  return { values: [...values, ...deferred.map(() => null)], deferred }
}
