import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import {
  plainTextContextMenuTargetChannel,
  richMarkdownContextMenuLinkTargetChannel,
  richMarkdownContextMenuTargetChannel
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
  let pendingRawLinkTarget: unknown = null
  let pendingPlainTextTarget = false
  let popup: ReturnType<typeof createEditableContextMenuPopup> | null = null
  let epoch = 0
  let disposed = false

  const onRichMarkdownTarget = (event: Electron.IpcMainEvent, value: unknown): void => {
    if (event.sender === rendererWebContents) {
      pendingRawTableTarget = value
    }
  }
  const onRichMarkdownLinkTarget = (event: Electron.IpcMainEvent, value: unknown): void => {
    if (event.sender === rendererWebContents) {
      pendingRawLinkTarget = value
    }
  }
  const onPlainTextTarget = (event: Electron.IpcMainEvent): void => {
    if (event.sender === rendererWebContents) {
      pendingPlainTextTarget = true
    }
  }
  const onContextMenu = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    const rawTableTarget = pendingRawTableTarget
    const rawLinkTarget = pendingRawLinkTarget
    const plainText = pendingPlainTextTarget
    pendingRawTableTarget = null
    pendingRawLinkTarget = null
    pendingPlainTextTarget = false
    const currentEpoch = ++epoch
    void Promise.all([
      import('./editable-context-menu'),
      import('./editable-context-menu-popup'),
      // Loaded only for a web link the renderer reported, so other menus skip browser detection.
      rawLinkTarget === null ? null : import('./editable-context-menu-link-section')
    ])
      .then(([menu, { createEditableContextMenuPopup }, linkMenu]) => {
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
        const link = linkMenu?.resolveEditableContextMenuLink(params, rawLinkTarget)
        const template = menu.buildEditableContextMenuTemplate(params, rendererWebContents, {
          tableTarget,
          plainText,
          linkSection: link
            ? linkMenu?.buildEditableContextMenuLinkSection(link, rendererWebContents, {
                x: params.x,
                y: params.y
              })
            : undefined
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
  ipcMain.on(richMarkdownContextMenuLinkTargetChannel, onRichMarkdownLinkTarget)
  ipcMain.on(plainTextContextMenuTargetChannel, onPlainTextTarget)
  rendererWebContents.on('context-menu', onContextMenu)

  const reset = (): void => {
    epoch += 1
    popup?.close()
    pendingRawTableTarget = null
    pendingRawLinkTarget = null
    pendingPlainTextTarget = false
  }

  return {
    reset,
    dispose: () => {
      disposed = true
      reset()
      ipcMain.removeListener(richMarkdownContextMenuTargetChannel, onRichMarkdownTarget)
      ipcMain.removeListener(richMarkdownContextMenuLinkTargetChannel, onRichMarkdownLinkTarget)
      ipcMain.removeListener(plainTextContextMenuTargetChannel, onPlainTextTarget)
    }
  }
}
