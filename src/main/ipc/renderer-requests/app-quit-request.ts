import { isFullTrustUIRenderer } from '../ui'
import type { FullTrustRendererSender } from './main-renderer-sender-trust'

/** Ordinary user quit for the app window's main frame; close guards and quit vetoes may still cancel it. */
export function handleAppQuitRequest(
  event: { sender: FullTrustRendererSender & { mainFrame: unknown }; senderFrame: unknown },
  quit: () => void
): void {
  if (isFullTrustUIRenderer(event.sender) && event.senderFrame === event.sender.mainFrame) {
    quit()
  }
}
