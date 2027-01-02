import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { splitDraftRowKey, type DurableDraftRowBackend } from './durable-draft-rows'

type DeviceStoreDraftOptions = { shrinkOverCap?: (value: unknown) => unknown }

/** `shrinkOverCap`: what to store instead of a value past the store's cap (null clears), for owners that don't pre-fit. */
export function deviceStoreDraftBackend(
  store: PageDeviceStore,
  key: string,
  options: DeviceStoreDraftOptions = {}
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
      let kept = value
      let encoded = kept === null ? null : encodeDeviceStoreValue(kept)
      // A value past the cap is refused and would leave an older one behind, so it is shrunk or cleared instead.
      while (options.shrinkOverCap && (encoded?.length ?? 0) > DEVICE_STORE_MAX_VALUE_LENGTH) {
        kept = options.shrinkOverCap(kept)
        encoded = kept === null ? null : encodeDeviceStoreValue(kept)
      }
      return (await store.write('draft', [{ key, value: encoded }], signal)).written
    }
  }
}

// An older shell grants no store; there the row lives only as long as the page.
export const MEMORY_BACKEND: DurableDraftRowBackend = {
  read: async () => ({ ok: true, value: null }),
  write: async () => true
}

/** The device store when the shell grants it, else memory only, as before the store existed. */
export function pageDraftRowBackend(
  key: string,
  options: DeviceStoreDraftOptions = {}
): DurableDraftRowBackend {
  const { hostId, storeKey } = splitDraftRowKey(key)
  const store = readPageDeviceStore(hostId)
  return store?.available() ? deviceStoreDraftBackend(store, storeKey, options) : MEMORY_BACKEND
}
