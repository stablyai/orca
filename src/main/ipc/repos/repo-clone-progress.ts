import type { WebContents } from 'electron'
import { sendToSenderWindow } from '../../window/app-window-routing'

export function emitCloneProgressFromText(
  sender: Pick<WebContents, 'isDestroyed' | 'send'>,
  text: string
): void {
  for (const line of text.split(/[\r\n]+/)) {
    const match = line.match(/^([\w\s]+):\s+(\d+)%/)
    if (match) {
      sendToSenderWindow(sender, 'repos:clone-progress', {
        phase: match[1].trim(),
        percent: Number.parseInt(match[2], 10)
      })
    }
  }
}
