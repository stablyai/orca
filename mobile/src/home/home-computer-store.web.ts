import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import type { PageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'

/** One computer's rows on this phone, over that computer's bridge; null while it has none, or on an older app. */
export function homeComputerStore(hostId: string): PageDeviceStore | null {
  const store = readPageComputers()?.storeOf(hostId)
  return store?.available() ? store : null
}
