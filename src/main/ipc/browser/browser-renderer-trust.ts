import {
  isTrustedMainRendererSender,
  type MainRendererSender
} from '../renderer-requests/main-renderer-sender-trust'

let trustedBrowserRendererWebContentsId: number | null = null
// Live popout windows only; an id leaves the set when its window closes.
const browserPopoutRendererWebContentsIds = new Set<number>()

export function setTrustedBrowserRendererWebContentsId(webContentsId: number | null): void {
  trustedBrowserRendererWebContentsId = webContentsId
}

export function registerBrowserPopoutRendererWebContentsId(webContentsId: number): () => void {
  browserPopoutRendererWebContentsIds.add(webContentsId)
  return () => {
    browserPopoutRendererWebContentsIds.delete(webContentsId)
  }
}

export function isBrowserPopoutRendererSender(
  sender: Pick<MainRendererSender, 'id' | 'isDestroyed' | 'getType'>
): boolean {
  return (
    !sender.isDestroyed() &&
    sender.getType() === 'window' &&
    browserPopoutRendererWebContentsIds.has(sender.id)
  )
}

export function isTrustedBrowserRenderer(sender: MainRendererSender): boolean {
  return (
    isTrustedMainRendererSender(sender, trustedBrowserRendererWebContentsId) ||
    isBrowserPopoutRendererSender(sender)
  )
}
