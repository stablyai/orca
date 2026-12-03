import type { BrowserWindow } from 'electron'
import { sendToAllFullWindowsOrFallback } from '../../window/app-window-routing'

export function emitCloneProgressFromText(mainWindow: BrowserWindow, text: string): void {
  for (const line of text.split(/[\r\n]+/)) {
    const match = line.match(/^([\w\s]+):\s+(\d+)%/)
    if (match) {
      sendToAllFullWindowsOrFallback(mainWindow, 'repos:clone-progress', {
        phase: match[1].trim(),
        percent: Number.parseInt(match[2], 10)
      })
    }
  }
}
