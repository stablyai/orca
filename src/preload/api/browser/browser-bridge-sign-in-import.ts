import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  BROWSER_SIGN_IN_IMPORT_OFFER_CHANGED_CHANNEL,
  BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL,
  BROWSER_SIGN_IN_IMPORT_OFFER_RESPOND_CHANNEL,
  type BrowserSignInImportOfferChangedEvent
} from '../../../shared/browser/cookies/browser-sign-in-import-offer'
import type { PreloadApi } from '../../api-types'

export const browserSignInImportApi = {
  onSignInImportOfferChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: BrowserSignInImportOfferChangedEvent
    ): void => callback(data)
    return subscribeToIpc(BROWSER_SIGN_IN_IMPORT_OFFER_CHANGED_CHANNEL, listener)
  },
  listSignInImportOffers: () => ipcRenderer.invoke(BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL),
  respondSignInImportOffer: (args) =>
    ipcRenderer.invoke(BROWSER_SIGN_IN_IMPORT_OFFER_RESPOND_CHANNEL, args)
} satisfies Pick<
  PreloadApi['browser'],
  'onSignInImportOfferChanged' | 'listSignInImportOffers' | 'respondSignInImportOffer'
>
