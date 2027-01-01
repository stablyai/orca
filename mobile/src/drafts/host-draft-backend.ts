import {
  deviceStoreDraftBackend,
  splitDraftRowKey,
  type DurableDraftRowBackend
} from './durable-draft-rows'

// Native Home has no page bridge to bind the paired computer to draft reads and writes.
export function hostDraftBackend(key: string): DurableDraftRowBackend {
  const { hostId, storeKey } = splitDraftRowKey(key)
  const store = async () => (await import('../device-store/device-store')).processDeviceStore()
  return deviceStoreDraftBackend(
    {
      available: () => true,
      read: async (table, keys) => (await store()).read(hostId, table, keys),
      write: async (table, ops) => (await store()).write(hostId, table, ops)
    },
    storeKey
  )
}
