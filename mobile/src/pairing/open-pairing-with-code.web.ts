import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'

/** The code goes to the app itself, never through a route a link could name. */
export function openPairingWithCode(code: string): void {
  void readPageComputers()
    ?.act({ action: 'pair-with-code', code })
    .catch(() => undefined)
}
