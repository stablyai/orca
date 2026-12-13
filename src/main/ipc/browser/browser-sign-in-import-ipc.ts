import { ipcMain } from 'electron'
import {
  BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL,
  BROWSER_SIGN_IN_IMPORT_OFFER_RESPOND_CHANNEL,
  type BrowserSignInImportOfferAction,
  type BrowserSignInImportOfferChangedEvent
} from '../../../shared/browser/cookies/browser-sign-in-import-offer'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  browserSignInImportOffersLoaded,
  setBrowserSignInImportEnabledSource
} from '../../browser/cookies/sign-in-import/browser-sign-in-import-settings'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

export type BrowserSignInImportSettingsSource = {
  getSettings: () => Pick<GlobalSettings, 'browserSuggestSignInImport'>
  onSettingsChanged?: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
}

// Lazy: the offers module loads when the first browsing page attaches.
const loadOffers = () =>
  import('../../browser/cookies/sign-in-import/browser-sign-in-import-offers')

const ACTIONS: readonly BrowserSignInImportOfferAction[] = ['not-now', 'never', 'imported']
let stopSettingsSync: (() => void) | undefined

export function registerBrowserSignInImportHandlers(
  store: BrowserSignInImportSettingsSource
): void {
  setBrowserSignInImportEnabledSource(
    () => store.getSettings().browserSuggestSignInImport !== false
  )
  stopSettingsSync?.()
  stopSettingsSync = store.onSettingsChanged?.((updates) => {
    if (!('browserSuggestSignInImport' in updates) || !browserSignInImportOffersLoaded()) {
      return
    }
    const enabled = store.getSettings().browserSuggestSignInImport !== false
    void loadOffers()
      .then(({ onBrowserSignInImportEnabledChanged }) =>
        onBrowserSignInImportEnabledChanged(enabled)
      )
      .catch(() => {})
  })
  ipcMain.removeHandler(BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL)
  ipcMain.removeHandler(BROWSER_SIGN_IN_IMPORT_OFFER_RESPOND_CHANNEL)

  ipcMain.handle(
    BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL,
    async (event): Promise<BrowserSignInImportOfferChangedEvent[]> => {
      if (!isTrustedBrowserRenderer(event.sender) || !browserSignInImportOffersLoaded()) {
        return []
      }
      const { listBrowserSignInImportOffers } = await loadOffers()
      return listBrowserSignInImportOffers(event.sender)
    }
  )

  ipcMain.handle(
    BROWSER_SIGN_IN_IMPORT_OFFER_RESPOND_CHANNEL,
    async (
      event,
      args: { browserPageId?: unknown; offerId?: unknown; action?: unknown } | undefined
    ): Promise<boolean> => {
      const action = ACTIONS.find((candidate) => candidate === args?.action)
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        typeof args?.browserPageId !== 'string' ||
        typeof args.offerId !== 'string' ||
        !action
      ) {
        return false
      }
      const { respondToBrowserSignInImportOffer } = await loadOffers()
      return respondToBrowserSignInImportOffer(event.sender, {
        browserPageId: args.browserPageId,
        offerId: args.offerId,
        action
      })
    }
  )
}
