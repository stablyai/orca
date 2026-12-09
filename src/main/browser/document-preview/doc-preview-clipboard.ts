import { BrowserWindow, Menu, clipboard } from 'electron'
import { letterKeyMatches } from '../../../shared/keybindings/matching-key'
import type { ParsedKeybinding } from '../../../shared/keybindings/types'
import { translateMain } from '../../i18n/main-i18n'

const COPY_SHORTCUT_PARSED: ParsedKeybinding = {
  mod: true,
  meta: false,
  control: false,
  alt: false,
  shift: false,
  key: 'C'
}

const READ_SELECTION_SCRIPT = `(() => {
  const active = document.activeElement
  if (active instanceof HTMLInputElement && active.type === 'password') return ''
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    const start = active.selectionStart
    const end = active.selectionEnd
    if (typeof start === 'number' && typeof end === 'number' && end > start) {
      return active.value.slice(start, end)
    }
  }
  return window.getSelection()?.toString() ?? ''
})()`

export type DocPreviewClipboardGuest = Pick<
  Electron.WebContents,
  'on' | 'off' | 'isDestroyed' | 'executeJavaScript'
>

export type DocPreviewClipboardDeps = {
  platform?: NodeJS.Platform
  writeText?: (text: string) => void
  popupContextMenu?: (template: Electron.MenuItemConstructorOptions[]) => void
}

export function isDocPreviewCopyShortcut(
  input: Pick<Electron.Input, 'type' | 'key' | 'code' | 'meta' | 'control' | 'shift' | 'alt'>,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (input.type !== 'keyDown' || input.shift || input.alt) {
    return false
  }
  const hasPrimary = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta
  return hasPrimary && letterKeyMatches(input, 'C', COPY_SHORTCUT_PARSED, platform)
}

/**
 * Routes `workspace-doc` copy shortcuts and context-menu Copy through main-process `clipboard`
 * so non-persistent `orca-doc-preview` copies avoid Chromium's off-the-record pasteboard flags.
 */
export function setupDocPreviewClipboard(
  guest: DocPreviewClipboardGuest,
  host: Pick<Electron.WebContents, 'isDestroyed'>,
  deps: DocPreviewClipboardDeps = {}
): () => void {
  const platform = deps.platform ?? process.platform
  const writeText = deps.writeText ?? ((text: string) => clipboard.writeText(text))
  const popupContextMenu =
    deps.popupContextMenu ??
    ((template: Electron.MenuItemConstructorOptions[]) => {
      const window = host.isDestroyed()
        ? null
        : BrowserWindow.fromWebContents(host as Electron.WebContents)
      if (window) {
        Menu.buildFromTemplate(template).popup({ window })
      }
    })

  const onBeforeInput = (event: Electron.Event, input: Electron.Input): void => {
    if (!isDocPreviewCopyShortcut(input, platform)) {
      return
    }
    event.preventDefault()
    void Promise.resolve(guest.executeJavaScript(READ_SELECTION_SCRIPT, true))
      .then((selected) => {
        if (!guest.isDestroyed() && typeof selected === 'string' && selected.length > 0) {
          writeText(selected)
        }
      })
      .catch(() => {})
  }

  const onContextMenu = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    const selectionText = typeof params.selectionText === 'string' ? params.selectionText : ''
    const hasSelection = selectionText.length > 0
    popupContextMenu([
      {
        label: translateMain('auto.main.window.contextMenu.copy', 'Copy'),
        enabled: hasSelection,
        click: () => {
          if (hasSelection) {
            writeText(selectionText)
          }
        }
      }
    ])
  }

  guest.on('before-input-event', onBeforeInput)
  guest.on('context-menu', onContextMenu)

  return () => {
    try {
      guest.off('before-input-event', onBeforeInput)
      guest.off('context-menu', onContextMenu)
    } catch {
      // guest may already be destroyed
    }
  }
}
