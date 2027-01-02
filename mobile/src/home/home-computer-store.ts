import type { PageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'

/** One computer's rows on this phone. */
export function homeComputerStore(hostId: string): PageDeviceStore | null {
  const store = async () => (await import('../device-store/device-store')).processDeviceStore()
  return {
    available: () => true,
    read: async (table, keys) => (await store()).read(hostId, table, keys),
    write: async (table, ops) => (await store()).write(hostId, table, ops)
  }
}
