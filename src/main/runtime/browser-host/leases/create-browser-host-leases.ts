import type { ClientPageList } from '../../browser/client-pages/runtime-browser-client-page'
import { retainRuntimeBrowserClientPageRecord } from '../../browser/client-pages/runtime-browser-client-page-release'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { releaseBrowserClientDownloadTransfersForPage } from '../../browser/downloads/browser-client-download-transfer-store'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import { BrowserHostLeaseRegistry } from './browser-host-lease-registry'

/** One runtime's leases, tied to its page records: a lost host keeps them, a retired page ends its start. */
export function createBrowserHostLeases(
  { key, runtimeId }: Pick<RuntimeHost, 'key' | 'runtimeId'>,
  notifyPageList: (page: ClientPageList) => void
): BrowserHostLeaseRegistry {
  const pages = getRuntimeBrowserPageRegistry(key)
  const leases = new BrowserHostLeaseRegistry({
    authorityRuntimeId: runtimeId,
    // Lists show published pages alone: one not published yet, or retired, is in no list.
    onClientPageInitializationChanged: ({ browserPageId }) => {
      const page = pages.getPage(browserPageId)
      if (page) {
        notifyPageList(page)
      }
    },
    onClientPageReleased: (browserPageId, pageHostGeneration) => {
      void releaseBrowserClientDownloadTransfersForPage(
        key,
        browserPageId,
        pageHostGeneration
      ).catch((error) => {
        console.warn('[browser-host-lease] download transfer cleanup failed:', error)
      })
    },
    onClientPageFenced: (browserPageId, placement) => {
      retainRuntimeBrowserClientPageRecord(pages, browserPageId, placement, notifyPageList)
    }
  })
  pages.setRetirementListener((page) => {
    leases.cancelClientPageInitialization(page.browserPageId, page.placement)
  })
  return leases
}
