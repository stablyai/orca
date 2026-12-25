import type {
  BrowserSignInImportOfferAction,
  BrowserSignInImportOfferChangedEvent
} from '../../../shared/browser/cookies/browser-sign-in-import-offer'

/** window.api.browser members for the sign-in page's login import suggestion. */
export type BrowserSignInImportApi = {
  onSignInImportOfferChanged: (
    callback: (event: BrowserSignInImportOfferChangedEvent) => void
  ) => () => void
  listSignInImportOffers: () => Promise<BrowserSignInImportOfferChangedEvent[]>
  respondSignInImportOffer: (args: {
    browserPageId: string
    offerId: string
    action: BrowserSignInImportOfferAction
  }) => Promise<boolean>
}
