import { useAppStore } from '@/store/index'
import { createBrowserPageNotices, useBrowserPageNotice } from './browser-page-notices'
import type { BrowserSignInImportOffer } from '#shared/browser/cookies/browser-sign-in-import-offer'

const NOTICE_EFFECT_GRACE_MS = 100
let importsRunning = 0

/** While a local/client banner import runs, it reports the result itself; page-wide notices stay out. */
export async function runBrowserSignInImport<T>(
  run: () => Promise<T>,
  usesSharedImportState: boolean = true
): Promise<T> {
  if (!usesSharedImportState) {
    return run()
  }
  importsRunning += 1
  try {
    return await run()
  } finally {
    const store = useAppStore.getState()
    if (store.browserSessionImportState?.status !== 'importing') {
      store.clearBrowserSessionImportState()
    }
    // Why a grace period: pages consume that state in effects, which can still be pending here.
    setTimeout(() => {
      importsRunning -= 1
    }, NOTICE_EFFECT_GRACE_MS)
  }
}

export function isBrowserSignInImportRunning(): boolean {
  return importsRunning > 0
}

const offers = createBrowserPageNotices<BrowserSignInImportOffer>()

function setOffer(browserPageId: string, offer: BrowserSignInImportOffer | null): void {
  if ((offers.get(browserPageId)?.offerId ?? null) !== (offer?.offerId ?? null)) {
    offers.set(browserPageId, offer)
  }
}

/** Hides the banner now if it still shows this offer; main hears the answer separately. */
export function clearBrowserSignInImportOffer(browserPageId: string, offerId: string): void {
  if (offers.get(browserPageId)?.offerId === offerId) {
    setOffer(browserPageId, null)
  }
}

export function registerBrowserSignInImportOfferIpcBridge(unsubs: (() => void)[]): void {
  const browserApi = window.api?.browser
  if (!browserApi?.onSignInImportOfferChanged) {
    return
  }
  let active = true
  let replaying = true
  const updatedSinceAttach = new Set<string>()
  const unsubscribe = browserApi.onSignInImportOfferChanged(({ browserPageId, offer }) => {
    if (replaying) {
      updatedSinceAttach.add(browserPageId)
    }
    setOffer(browserPageId, offer)
  })
  // Replay live offers so a renderer remount keeps the banners it had.
  const listPromise = browserApi.listSignInImportOffers?.()
  if (listPromise) {
    void listPromise
      .then((events) => {
        for (const { browserPageId, offer } of events) {
          if (active && !updatedSinceAttach.has(browserPageId)) {
            setOffer(browserPageId, offer)
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        replaying = false
        updatedSinceAttach.clear()
      })
  } else {
    replaying = false
  }
  unsubs.push(() => {
    active = false
    replaying = false
    updatedSinceAttach.clear()
    unsubscribe()
    for (const browserPageId of offers.pageIds()) {
      setOffer(browserPageId, null)
    }
  })
}

export function useBrowserSignInImportOffer(
  browserPageId: string
): BrowserSignInImportOffer | null {
  return useBrowserPageNotice(offers, browserPageId)
}
