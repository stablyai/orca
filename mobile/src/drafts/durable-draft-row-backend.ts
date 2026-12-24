import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import type { DurableDraftRowBackend } from './durable-draft-rows'

/** `clearOverCap`: write a value past the store's cap as a clear, encoding it once, for owners that don't pre-fit. */
export function deviceStoreDraftBackend(
  store: PageDeviceStore,
  key: string,
  options: { clearOverCap?: boolean } = {}
): DurableDraftRowBackend {
  return {
    read: async () => {
      const read = await store.read('draft', [key])
      if (read.status !== 'ok') {
        return { ok: false }
      }
      const raw = read.values[0] ?? null
      const value = raw === null ? null : decodeDeviceStoreValue(raw)
      if (value === undefined) {
        // A value that fails to decode is removed, never shown.
        await store.write('draft', [{ key, value: null }])
        return { ok: true, value: null }
      }
      return { ok: true, value }
    },
    write: async (value, signal) => {
      const encoded = value === null ? null : encodeDeviceStoreValue(value)
      // A value past the cap is refused and would leave an older one behind, so it is cleared instead.
      const clear = options.clearOverCap && (encoded?.length ?? 0) > DEVICE_STORE_MAX_VALUE_LENGTH
      return (await store.write('draft', [{ key, value: clear ? null : encoded }], signal)).written
    }
  }
}

// An older shell grants no store; there the row lives only as long as the page.
const MEMORY_BACKEND: DurableDraftRowBackend = {
  read: async () => ({ ok: true, value: null }),
  write: async () => true
}

/** The device store when the shell grants it, else memory only, as before the store existed. */
export function pageDraftRowBackend(
  key: string,
  options: { clearOverCap?: boolean } = {}
): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  return store?.available() ? deviceStoreDraftBackend(store, key, options) : MEMORY_BACKEND
}
