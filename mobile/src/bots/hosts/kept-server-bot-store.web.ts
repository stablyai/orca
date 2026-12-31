// Web-shell device store adapter: each paired host reads and writes only its own partition.
import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import { readPageHostProfile } from '../../mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { KeptServerBotStore } from './kept-server-bot-store'

const READ_UNAVAILABLE = { status: 'unavailable' } as const
const WRITE_UNAVAILABLE = { written: false, refusal: 'unavailable' } as const

function pageStoreForHost(hostId: string): PageDeviceStore | null {
  const computers = readPageComputers()
  if (computers !== null) {
    return computers.storeOf(hostId)
  }
  const host = readPageHostProfile()
  return host?.id === hostId ? readPageDeviceStore() : null
}

async function openPageStoreForHost(hostId: string): Promise<PageDeviceStore | null> {
  const computers = readPageComputers()
  if (computers !== null) {
    return computers.storeOf(hostId) ?? (await computers.openStore(hostId))
  }
  return pageStoreForHost(hostId)
}

const webStore: KeptServerBotStore = {
  async read(hostId, table, keys) {
    const store = await openPageStoreForHost(hostId)
    return store ? store.read(table, keys) : READ_UNAVAILABLE
  },
  async write(hostId, table, ops) {
    const store = pageStoreForHost(hostId)
    if (!store) {
      return WRITE_UNAVAILABLE
    }
    const result = await store.write(table, ops)
    return result.written
      ? result
      : { written: false, refusal: result.refusal === 'bad-key' ? 'unavailable' : result.refusal }
  }
}

export async function keptServerBotStore(): Promise<KeptServerBotStore | null> {
  return readPageComputers() !== null || readPageDeviceStore() !== null ? webStore : null
}
