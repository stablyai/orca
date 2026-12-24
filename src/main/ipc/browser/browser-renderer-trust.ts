import { isFullTrustRendererSender } from '../renderer-requests/main-renderer-sender-trust'

export function isTrustedBrowserRenderer(sender: Electron.WebContents): boolean {
  return isFullTrustRendererSender(sender)
}
