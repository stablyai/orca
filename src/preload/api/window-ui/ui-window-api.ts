import type { AgentSessionAttachmentClipboardTarget } from '../../../shared/agent-session/agent-session-attachments'
import type { ClipboardImageThumbnail } from '../../../shared/clipboard/clipboard-image'
import type { ReadClipboardTextOptions } from '../../../shared/clipboard/clipboard-text'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '../../../shared/clipboard/clipboard-paste-content'
import type { TitleBarOverlayColors } from '../../../shared/app-lifecycle/windows/title-bar-overlay-colors'
import type { AppMenuSelectionAction } from '../../../shared/ui-chrome/app-menu-selection-action'
import type {
  RichMarkdownContextMenuCommandPayload,
  RichMarkdownContextMenuTableTarget
} from '../../../shared/editor/markdown/rich-markdown-context-menu'

export type AppMenuItem = {
  id?: string
  type: string
  label: string
  enabled: boolean
  checked: boolean
  accelerator?: string
  submenu?: AppMenuItem[]
}

/** Where an item was in the snapshot; `index` counts visible items. */
export type AppMenuStep = { index: number; label: string; id?: string }

/** `path` runs from the top-level menu down to the item; the keys are those held during the click. */
export type AppMenuClick = { path: AppMenuStep[]; ctrlKey: boolean; shiftKey: boolean }

export type UiWindowApi = {
  readClipboardText: (options?: ReadClipboardTextOptions) => Promise<string>
  /** One clipboard read for a whole paste: text, copied files, link HTML and image presence. */
  readClipboardPasteContent: (
    options?: ReadClipboardPasteContentOptions
  ) => Promise<ClipboardPasteContent>
  readSelectionClipboardText: (options?: ReadClipboardTextOptions) => Promise<string>
  saveClipboardImageAsTempFile: (args?: {
    connectionId?: string | null
    runtimeEnvironmentId?: string | null
    agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
    /** A native-chat composer paste, kept where its draft can bring it back. */
    forNativeChatDraft?: boolean
    /** With `forNativeChatDraft`: a structured chat on this machine, whose sends claim its pastes. */
    forStructuredChat?: boolean
    /** Web client only: the paste event's picture, since insecure origins have no async clipboard. */
    eventImage?: Blob
    /** A marked notes image to save in place of the clipboard's image. */
    png?: Uint8Array
    /** The name a marked notes image is saved under, so its chip reads as which image it is. */
    fileName?: string
    /** Desktop only: the paste event's PNG as bytes (IPC cannot clone a Blob), saved before any native clipboard read. */
    eventImageBytes?: Uint8Array
  }) => Promise<string | null>
  /** Saves paste text on the execution host so the agent can read it. */
  savePastedTextAsFile: (args: {
    text: string
    runtimeEnvironmentId?: string | null
    agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
  }) => Promise<string>
  clipboardHasImage: () => Promise<boolean | null>
  /** Only files inside Orca's paste folder count as kept. */
  restoreNativeChatPastes: (
    paths: string[]
  ) => Promise<{ path: string; kept: boolean; exists: boolean }[]>
  /** A sweep tried to remove this chat-attachment upload folder; drafts naming it check again. */
  onAgentSessionUploadRemoved: (callback: (uploadDir: string) => void) => () => void
  readClipboardImageThumbnail: () => Promise<ClipboardImageThumbnail | null>
  clipboardWriteRevision?: () => number
  writeClipboardText: (text: string) => Promise<void>
  writeTerminalClipboardText: (text: string) => Promise<void>
  /** For a secret: cleared after a minute if it's still there; clearsLater false where that isn't promised. */
  writeSecretClipboardText: (text: string) => Promise<{ clearsLater: boolean }>
  writeSelectionClipboardText: (text: string) => Promise<void>
  writeClipboardImage: (dataUrl: string) => Promise<void>
  performNativePaste: (options?: { mode?: 'paste' | 'paste-and-match-style' }) => void
  /** Reports native action dispatch, not clipboard delivery. */
  performNativeSelectionAction: (action: AppMenuSelectionAction) => Promise<boolean>
  writeClipboardFile: (
    args:
      | {
          filePath: string
          connectionId?: string | null
        }
      | string
  ) => Promise<{ ok: boolean; reason?: string }>
  getZoomLevel: () => number
  setZoomLevel: (level: number) => void
  /** True when the window was created with Electron's native Window Controls Overlay. */
  hasNativeTitleBarOverlay?: boolean
  syncWindowChrome: (zoomFactor: number, colors?: TitleBarOverlayColors) => void
  setMarkdownEditorFocused: (focused: boolean) => void
  setRichMarkdownContextMenuTarget: (target: RichMarkdownContextMenuTableTarget | null) => void
  markPlainTextContextMenuTarget: () => void
  setTerminalInputFocused: (focused: boolean) => void
  setFloatingFocus: (state: { panelFocused: boolean; terminalFocused: boolean }) => void
  setShortcutRecorderFocused: (focused: boolean) => void
  setSandboxedFrameFocused: (focused: boolean) => void
  onRichMarkdownContextCommand: (
    callback: (payload: RichMarkdownContextMenuCommandPayload) => void
  ) => () => void
  onFullscreenChanged: (callback: (isFullScreen: boolean) => void) => () => void
  /** Fires when the user starts dragging the window (macOS/Windows). */
  onWindowWillMove?: (callback: () => void) => () => void
  minimize: () => void
  maximize: () => void
  isMaximized: () => Promise<boolean>
  onMaximizeChanged: (callback: (isMaximized: boolean) => void) => () => void
  /** Focused, shown and not minimized, from the owning window itself. */
  isWindowActive: () => Promise<boolean>
  onWindowActiveChanged: (callback: (active: boolean) => void) => () => void
  /** Shown and not minimized (includes unfocused visible windows), from the owning window itself. */
  isWindowShown?: () => Promise<boolean>
  onWindowShownChanged?: (callback: (shown: boolean) => void) => () => void
  requestClose: () => void
  /** Native application menu for the themed titlebar "⋯" dropdown (Windows/Linux). */
  getAppMenu: () => Promise<AppMenuItem[]>
  /** Main drops a click whose path no longer matches the menu. */
  activateAppMenuItem: (click: AppMenuClick) => void
  openSettings: () => void
  onWindowCloseRequested: (callback: (data: { isQuitting: boolean }) => void) => () => void
  confirmWindowClose: () => void
  /** The user kept the window after a close request, which also cancels a pending quit. */
  cancelWindowClose: () => void
  notifyWindowRevealed: () => void
}
