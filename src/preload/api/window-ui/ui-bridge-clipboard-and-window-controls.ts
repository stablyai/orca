import { sleepingMailUiApi } from './ui-sleeping-mail-api'
import { wslMoveTypingLockUiApi } from './ui-wsl-move-typing-lock-api'
import { historySwipeUiApi } from './ui-history-swipe-api'
import type { AgentShortcutContext } from '#shared/keybindings/keybinding-feature-gates'
import type { AgentSessionAttachmentClipboardTarget } from '#shared/agent-session/agent-session-attachments'
import { ipcRenderer, webFrame } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  clipboardWriteRevision,
  notePreloadClipboardWrite,
  trackClipboardWrite
} from '../clipboard-write-revision'
import {
  richMarkdownContextMenuCommandChannel,
  richMarkdownContextMenuTargetChannel,
  plainTextContextMenuTargetChannel,
  type RichMarkdownContextMenuCommandPayload,
  type RichMarkdownContextMenuTableTarget
} from '#shared/editor/markdown/rich-markdown-context-menu'
import type { RuntimeNavigationTarget } from '#shared/remote-runtime/session-graph/runtime-navigation'
import type { TerminalSurfaceCloseNotice } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { ClipboardImageThumbnail } from '#shared/clipboard/clipboard-image'
import type { ReadClipboardTextOptions } from '#shared/clipboard/clipboard-text'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '#shared/clipboard/clipboard-paste-content'
import type {
  AgentPaneActivityReply,
  AgentPaneActivityRequest
} from '#shared/agent-status/presentation/agent-list-status'
import type { TitleBarOverlayColors } from '#shared/app-lifecycle/windows/title-bar-overlay-colors'
import type { WindowNotchCutout } from '#shared/ui-chrome/window-notch-cutout'
import type { AppMenuSelectionAction } from '#shared/ui-chrome/app-menu-selection-action'
import type { PreloadApi } from '../../api-types'

export const uiClipboardAndWindowControlsApi = {
  onOpenDiffFromMobile: (
    callback: (data: {
      worktreeId: string
      filePath: string
      relativePath: string
      staged: boolean
      oldPath?: string
      runtimeEnvironmentId?: string | null
      navigation?: RuntimeNavigationTarget
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        worktreeId: string
        filePath: string
        relativePath: string
        staged: boolean
        oldPath?: string
        runtimeEnvironmentId?: string | null
        navigation?: RuntimeNavigationTarget
      }
    ) => callback(data)
    return subscribeToIpc('ui:openDiffFromMobile', listener)
  },
  onCloseTerminal: (callback: (target: TerminalSurfaceCloseNotice) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: TerminalSurfaceCloseNotice) =>
      callback(target)
    return subscribeToIpc('ui:closeTerminal', listener)
  },
  onTerminalTabCloseRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) =>
      callback(request)
    return subscribeToIpc('ui:terminalTabCloseRequest', listener)
  },
  respondTerminalTabClose: (response) => {
    ipcRenderer.send('ui:terminalTabCloseResponse', response)
  },
  onTerminalPaneMoveToNewTabRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) =>
      callback(request)
    return subscribeToIpc('ui:terminalPaneMoveToNewTabRequest', listener)
  },
  replyTerminalPaneMoveToNewTab: (reply) => {
    ipcRenderer.send('ui:terminalPaneMoveToNewTabReply', reply)
  },
  onWorkspaceSleep: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: Parameters<typeof callback>[0]) =>
      callback(notice)
    return subscribeToIpc('ui:workspaceSleep', listener)
  },
  onProjectMovePause: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) =>
      callback(request)
    return subscribeToIpc('ui:projectMovePause', listener)
  },
  respondProjectMovePause: (response) => {
    ipcRenderer.send('ui:projectMovePauseResponse', response)
  },
  ...sleepingMailUiApi,
  ...wslMoveTypingLockUiApi,
  ...historySwipeUiApi,
  onApplyAgentPaneActivity: (callback: (data: AgentPaneActivityRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgentPaneActivityRequest) =>
      callback(data)
    return subscribeToIpc('ui:applyAgentPaneActivity', listener)
  },
  replyAgentPaneActivity: (reply: AgentPaneActivityReply): void => {
    ipcRenderer.send('ui:agentPaneActivityReply', reply)
  },
  onTerminalZoom: (callback: (direction: 'in' | 'out' | 'reset') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, direction: 'in' | 'out' | 'reset') =>
      callback(direction)
    return subscribeToIpc('terminal:zoom', listener)
  },
  readClipboardText: (options?: ReadClipboardTextOptions): Promise<string> =>
    ipcRenderer.invoke('clipboard:readText', options),
  readClipboardPasteContent: (
    options?: ReadClipboardPasteContentOptions
  ): Promise<ClipboardPasteContent> => ipcRenderer.invoke('clipboard:readPasteContent', options),
  readSelectionClipboardText: (options?: ReadClipboardTextOptions): Promise<string> =>
    ipcRenderer.invoke('clipboard:readSelectionText', options),
  saveClipboardImageAsTempFile: (args?: {
    connectionId?: string | null
    runtimeEnvironmentId?: string | null
    agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
    forNativeChatDraft?: boolean
    forStructuredChat?: boolean
    /** A marked notes image to save in place of the clipboard's image. */
    png?: Uint8Array
    /** The name `png` is saved under. */
    fileName?: string
    eventImageBytes?: Uint8Array
  }): Promise<string | null> => ipcRenderer.invoke('clipboard:saveImageAsTempFile', args),
  savePastedTextAsFile: (args: {
    text: string
    runtimeEnvironmentId?: string | null
    agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
  }): Promise<string> => ipcRenderer.invoke('clipboard:savePastedTextAsFile', args),
  clipboardHasImage: (): Promise<boolean> => ipcRenderer.invoke('clipboard:hasImage'),
  restoreNativeChatPastes: (
    paths: string[]
  ): Promise<{ path: string; kept: boolean; exists: boolean }[]> =>
    ipcRenderer.invoke('clipboard:restoreNativeChatPastes', paths),
  onAgentSessionUploadRemoved: (callback: (uploadDir: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, uploadDir: string): void =>
      callback(uploadDir)
    return subscribeToIpc('app:agentSessionUploadRemoved', listener)
  },
  readClipboardImageThumbnail: (): Promise<ClipboardImageThumbnail | null> =>
    ipcRenderer.invoke('clipboard:readImageThumbnail'),
  clipboardWriteRevision,
  writeClipboardText: (text: string): Promise<void> =>
    trackClipboardWrite(ipcRenderer.invoke('clipboard:writeText', text)),
  /** For a secret: cleared from the clipboard after a minute if it's still there. */
  writeSecretClipboardText: (text: string): Promise<{ clearsLater: boolean }> =>
    trackClipboardWrite(ipcRenderer.invoke('clipboard:writeSecretText', text)),
  writeTerminalClipboardText: (text: string): Promise<void> =>
    trackClipboardWrite(ipcRenderer.invoke('clipboard:writeTerminalText', text)),
  writeSelectionClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:writeSelectionText', text),
  writeClipboardImage: (dataUrl: string): Promise<void> =>
    trackClipboardWrite(ipcRenderer.invoke('clipboard:writeImage', dataUrl)),
  performNativePaste: (options?: { mode?: 'paste' | 'paste-and-match-style' }): void => {
    ipcRenderer.send('ui:performNativePaste', {
      mode: options?.mode === 'paste-and-match-style' ? 'paste-and-match-style' : 'paste'
    })
  },
  performNativeSelectionAction: async (action: AppMenuSelectionAction): Promise<boolean> => {
    if (action === 'copy') {
      notePreloadClipboardWrite()
    }
    try {
      return (await ipcRenderer.invoke('ui:performNativeSelectionAction', action)) === true
    } catch {
      return false
    }
  },
  writeClipboardFile: (
    args:
      | {
          filePath: string
          connectionId?: string | null
        }
      | string
  ): Promise<{ ok: boolean; reason?: string }> =>
    trackClipboardWrite(ipcRenderer.invoke('clipboard:writeFile', args)),
  getZoomLevel: (): number => webFrame.getZoomLevel(),
  setZoomLevel: (level: number): void => webFrame.setZoomLevel(level),
  hasNativeTitleBarOverlay: process.argv.includes('--orca-title-bar-overlay'),
  syncWindowChrome: (zoomFactor: number, colors?: TitleBarOverlayColors): void => {
    if (colors !== undefined) {
      ipcRenderer.send('ui:sync-window-chrome', zoomFactor, colors)
    } else {
      ipcRenderer.send('ui:sync-window-chrome', zoomFactor)
    }
  },
  setMarkdownEditorFocused: (focused: boolean): void => {
    ipcRenderer.send('ui:setMarkdownEditorFocused', focused)
  },
  setRichMarkdownContextMenuTarget: (target: RichMarkdownContextMenuTableTarget | null): void => {
    ipcRenderer.send(richMarkdownContextMenuTargetChannel, target)
  },
  markPlainTextContextMenuTarget: (): void => {
    ipcRenderer.send(plainTextContextMenuTargetChannel)
  },
  setTerminalInputFocused: (focused: boolean): void => {
    ipcRenderer.send('ui:setTerminalInputFocused', focused)
  },
  setFloatingFocus: (state: { panelFocused: boolean; terminalFocused: boolean }): void => {
    ipcRenderer.send('ui:setFloatingFocus', state)
  },
  setAgentShortcutContext: (context: AgentShortcutContext | null): void => {
    ipcRenderer.send('ui:setAgentShortcutContext', context)
  },
  setShortcutRecorderFocused: (focused: boolean): void => {
    ipcRenderer.send('ui:setShortcutRecorderFocused', focused)
  },
  setSandboxedFrameFocused: (focused: boolean): void => {
    ipcRenderer.send('ui:setSandboxedFrameFocused', focused)
  },
  setHasActiveWorkspace: (active: boolean): void => {
    ipcRenderer.send('ui:setHasActiveWorkspace', active)
  },
  onRichMarkdownContextCommand: (
    callback: (payload: RichMarkdownContextMenuCommandPayload) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: RichMarkdownContextMenuCommandPayload
    ) => callback(payload)
    return subscribeToIpc(richMarkdownContextMenuCommandChannel, listener)
  },
  onFullscreenChanged: (callback: (isFullScreen: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isFullScreen: boolean) =>
      callback(isFullScreen)
    return subscribeToIpc('window:fullscreen-changed', listener)
  },
  onNotchCutoutChanged: (callback: (cutout: WindowNotchCutout | null) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, cutout: WindowNotchCutout | null) =>
      callback(cutout)
    return subscribeToIpc('window:notch-cutout-changed', listener)
  },
  onWindowWillMove: (callback: () => void): (() => void) => {
    const listener = () => callback()
    return subscribeToIpc('window:will-move', listener)
  },
  onSystemResumed: (callback: () => void): (() => void) => {
    const listener = () => callback()
    return subscribeToIpc('system:resumed', listener)
  },
  minimize: (): void => {
    ipcRenderer.send('window:minimize')
  },
  maximize: (): void => {
    ipcRenderer.send('window:maximize')
  },
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),
  onMaximizeChanged: (callback: (isMaximized: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isMaximized: boolean) =>
      callback(isMaximized)
    return subscribeToIpc('window:maximize-changed', listener)
  },
  isWindowActive: (): Promise<boolean> => ipcRenderer.invoke('window:isActive'),
  onWindowActiveChanged: (callback: (active: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, active: boolean) => callback(active)
    return subscribeToIpc('window:active-changed', listener)
  },
  isWindowShown: (): Promise<boolean> => ipcRenderer.invoke('window:isShown'),
  onWindowShownChanged: (callback: (shown: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, shown: boolean) => callback(shown)
    return subscribeToIpc('window:shown-changed', listener)
  },
  isAccessibilitySupportEnabled: (): Promise<boolean> =>
    ipcRenderer.invoke('ui:isAccessibilitySupportEnabled'),
  onAccessibilitySupportChanged: (callback: () => void): (() => void) =>
    subscribeToIpc('ui:accessibilitySupportChanged', () => callback()),
  requestClose: (): void => {
    ipcRenderer.send('window:request-close')
  },
  popupMenu: (): void => {
    ipcRenderer.send('menu:popup')
  },
  openSettings: (): void => {
    ipcRenderer.send('ui:open-settings')
  },
  onWindowCloseRequested: (callback: (data: { isQuitting: boolean }) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { isQuitting: boolean; requestId?: number }
    ): void => {
      // Acknowledge before callbacks: a frozen renderer can block main from reaching will-quit.
      ipcRenderer.send('window:close-request-received', data?.requestId)
      callback({ isQuitting: data?.isQuitting ?? false })
    }
    return subscribeToIpc('window:close-requested', listener)
  },
  confirmWindowClose: (): void => {
    ipcRenderer.send('window:confirm-close')
  },
  cancelWindowClose: (): void => {
    ipcRenderer.send('window:close-cancelled')
  },
  notifyWindowRevealed: (): void => {
    ipcRenderer.send('ui:window-revealed')
  }
} satisfies Partial<PreloadApi['ui']>
