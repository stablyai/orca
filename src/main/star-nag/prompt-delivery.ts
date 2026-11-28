import { BrowserWindow, type WebContents } from 'electron'
import type { StarNagPromptMode } from '../../shared/telemetry/star-nag-telemetry'
import { rendererDocumentLifetime } from '../window/renderer-document-lifetime'

export type StarNagSurface = 'card' | 'toast'
export type StarNagPromptDelivery = { owner: WebContents; unwatch: () => void }

export function sendStarNagPrompt(
  payload: { mode: StarNagPromptMode; surface: StarNagSurface; promptId: number },
  target: WebContents | undefined,
  onLost: (owner: WebContents) => void
): StarNagPromptDelivery | null {
  const owner =
    target ??
    BrowserWindow.getAllWindows().find(
      (win) =>
        !win.isDestroyed() && !win.webContents.isCrashed() && !win.webContents.isLoadingMainFrame()
    )?.webContents
  if (!owner) {
    return null
  }
  const document = rendererDocumentLifetime(owner)
  if (document.aborted) {
    return null
  }
  try {
    owner.send('star-nag:show', payload)
  } catch {
    // The renderer can disappear before Electron reports its lifecycle event.
    return null
  }
  const retire = (): void => onLost(owner)
  document.addEventListener('abort', retire, { once: true })
  return { owner, unwatch: () => document.removeEventListener('abort', retire) }
}

/** Takes the star prompt down in every window. */
export function broadcastStarNagHide(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('star-nag:hide')
    }
  }
}
