import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import {
  plainTextContextMenuTargetChannel,
  richMarkdownContextMenuTargetChannel,
  richMarkdownImageContextMenuTargetChannel
} from '../../../shared/editor/markdown/rich-markdown-context-menu'
import type { createEditableContextMenuPopup } from './editable-context-menu-popup'

export type LazyEditableContextMenuController = {
  reset: () => void
  dispose: () => void
}

export function installLazyEditableContextMenu(
  mainWindow: BrowserWindow,
  rendererWebContents: WebContents
): LazyEditableContextMenuController {
  let pendingRawTableTarget: unknown = null
  let pendingPlainTextTarget = false
  let pendingRichMarkdownImageTarget = false
  let popup: ReturnType<typeof createEditableContextMenuPopup> | null = null
  let epoch = 0
  let disposed = false

  const onRichMarkdownTarget = (event: Electron.IpcMainEvent, value: unknown): void => {
    if (event.sender === rendererWebContents) {
      pendingRawTableTarget = value
    }
  }
  const onPlainTextTarget = (event: Electron.IpcMainEvent): void => {
    if (event.sender === rendererWebContents) {
      pendingPlainTextTarget = true
    }
  }
  const onRichMarkdownImageTarget = (event: Electron.IpcMainEvent): void => {
    if (event.sender === rendererWebContents) {
      pendingRichMarkdownImageTarget = true
    }
  }
  const onContextMenu = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    const rawTableTarget = pendingRawTableTarget
    const plainText = pendingPlainTextTarget
    const richMarkdownImage = pendingRichMarkdownImageTarget
    pendingRawTableTarget = null
    pendingPlainTextTarget = false
    pendingRichMarkdownImageTarget = false
    const currentEpoch = ++epoch
    void Promise.all([import('./editable-context-menu'), import('./editable-context-menu-popup')])
      .then(([menu, { createEditableContextMenuPopup }]) => {
        if (
          disposed ||
          epoch !== currentEpoch ||
          mainWindow.isDestroyed() ||
          rendererWebContents.isDestroyed()
        ) {
          return
        }
        const parsedTarget =
          rawTableTarget !== null
            ? menu.parseRichMarkdownContextMenuTableTarget(rawTableTarget)
            : null
        const tableTarget = menu.matchingRichMarkdownContextMenuTableTarget(params, parsedTarget)
        const template = menu.buildEditableContextMenuTemplate(params, rendererWebContents, {
          tableTarget,
          plainText,
          richMarkdownImage
        })
        if (template.length === 0) {
          return
        }
        popup ??= createEditableContextMenuPopup(mainWindow, rendererWebContents)
        // Context menu may precede focus mirroring; trust Electron's editable params.
        popup.open(template, params)
      })
      .catch((error: unknown) =>
        console.warn('[window] Failed to load editable context menu:', error)
      )
  }

  ipcMain.on(richMarkdownContextMenuTargetChannel, onRichMarkdownTarget)
  ipcMain.on(plainTextContextMenuTargetChannel, onPlainTextTarget)
  ipcMain.on(richMarkdownImageContextMenuTargetChannel, onRichMarkdownImageTarget)
  rendererWebContents.on('context-menu', onContextMenu)

  const reset = (): void => {
    epoch += 1
    popup?.close()
    pendingRawTableTarget = null
    pendingPlainTextTarget = false
    pendingRichMarkdownImageTarget = false
  }

  return {
    reset,
    dispose: () => {
      disposed = true
      reset()
      ipcMain.removeListener(richMarkdownContextMenuTargetChannel, onRichMarkdownTarget)
      ipcMain.removeListener(plainTextContextMenuTargetChannel, onPlainTextTarget)
      ipcMain.removeListener(richMarkdownImageContextMenuTargetChannel, onRichMarkdownImageTarget)
    }
  }
}
