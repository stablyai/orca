import { sleepingMailUiApi } from './ui-sleeping-mail-api'
import { historySwipeUiApi } from './ui-history-swipe-api'
import type { AgentSessionAttachmentClipboardTarget } from '../../../shared/agent-session/agent-session-attachments'
import { ipcRenderer, webFrame } from 'electron'
import {
  richMarkdownContextMenuCommandChannel,
  richMarkdownContextMenuTargetChannel,
  plainTextContextMenuTargetChannel,
  type RichMarkdownContextMenuCommandPayload,
  type RichMarkdownContextMenuTableTarget
} from '../../../shared/editor/markdown/rich-markdown-context-menu'
import type { RuntimeNavigationTarget } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { TerminalSurfaceCloseTarget } from '../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { ClipboardImageThumbnail } from '../../../shared/clipboard/clipboard-image'
import type { ReadClipboardTextOptions } from '../../../shared/clipboard/clipboard-text'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '../../../shared/clipboard/clipboard-paste-content'
import type {
  AgentPaneActivityReply,
  AgentPaneActivityRequest
} from '../../../shared/agent-status/presentation/agent-list-status'
import type { TitleBarOverlayColors } from '../../../shared/app-lifecycle/windows/title-bar-overlay-colors'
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
    ipcRenderer.on('ui:openDiffFromMobile', listener)
    return () => ipcRenderer.removeListener('ui:openDiffFromMobile', listener)
  },
  onCloseTerminal: (callback: (target: TerminalSurfaceCloseTarget) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: TerminalSurfaceCloseTarget) =>
      callback(target)
    ipcRenderer.on('ui:closeTerminal', listener)
    return () => ipcRenderer.removeListener('ui:closeTerminal', listener)
  },
  onTerminalTabCloseRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) =>
      callback(request)
    ipcRenderer.on('ui:terminalTabCloseRequest', listener)
    return () => ipcRenderer.removeListener('ui:terminalTabCloseRequest', listener)
  },
  respondTerminalTabClose: (response) => {
    ipcRenderer.send('ui:terminalTabCloseResponse', response)
  },
  onTerminalPaneMoveToNewTabRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) =>
      callback(request)
    ipcRenderer.on('ui:terminalPaneMoveToNewTabRequest', listener)
    return () => ipcRenderer.removeListener('ui:terminalPaneMoveToNewTabRequest', listener)
  },
  replyTerminalPaneMoveToNewTab: (reply) => {
    ipcRenderer.send('ui:terminalPaneMoveToNewTabReply', reply)
  },
  onWorkspaceSleep: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: Parameters<typeof callback>[0]) =>
      callback(notice)
    ipcRenderer.on('ui:workspaceSleep', listener)
    return () => ipcRenderer.removeListener('ui:workspaceSleep', listener)
  },
  onProjectMovePause: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) =>
      callback(request)
    ipcRenderer.on('ui:projectMovePause', listener)
    return () => ipcRenderer.removeListener('ui:projectMovePause', listener)
  },
  respondProjectMovePause: (response) => {
    ipcRenderer.send('ui:projectMovePauseResponse', response)
  },
  ...sleepingMailUiApi,
  ...historySwipeUiApi,
  onApplyAgentPaneActivity: (callback: (data: AgentPaneActivityRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgentPaneActivityRequest) =>
      callback(data)
    ipcRenderer.on('ui:applyAgentPaneActivity', listener)
    return () => ipcRenderer.removeListener('ui:applyAgentPaneActivity', listener)
  },
  replyAgentPaneActivity: (reply: AgentPaneActivityReply): void => {
    ipcRenderer.send('ui:agentPaneActivityReply', reply)
  },
  onTerminalZoom: (callback: (direction: 'in' | 'out' | 'reset') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, direction: 'in' | 'out' | 'reset') =>
      callback(direction)
    ipcRenderer.on('terminal:zoom', listener)
    return () => ipcRenderer.removeListener('terminal:zoom', listener)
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
    ipcRenderer.on('app:agentSessionUploadRemoved', listener)
    return () => ipcRenderer.removeListener('app:agentSessionUploadRemoved', listener)
  },
  readClipboardImageThumbnail: (): Promise<ClipboardImageThumbnail | null> =>
    ipcRenderer.invoke('clipboard:readImageThumbnail'),
  writeClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:writeText', text),
  /** For a secret: cleared from the clipboard after a minute if it's still there. */
  writeSecretClipboardText: (text: string): Promise<{ clearsLater: boolean }> =>
    ipcRenderer.invoke('clipboard:writeSecretText', text),
  writeTerminalClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:writeTerminalText', text),
  writeSelectionClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:writeSelectionText', text),
  writeClipboardImage: (dataUrl: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:writeImage', dataUrl),
  performNativePaste: (options?: { mode?: 'paste' | 'paste-and-match-style' }): void => {
    ipcRenderer.send('ui:performNativePaste', {
      mode: options?.mode === 'paste-and-match-style' ? 'paste-and-match-style' : 'paste'
    })
  },
  performNativeSelectionAction: async (action: 'copy' | 'select-all'): Promise<boolean> => {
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
  ): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke('clipboard:writeFile', args),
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
  setShortcutRecorderFocused: (focused: boolean): void => {
    ipcRenderer.send('ui:setShortcutRecorderFocused', focused)
  },
  setSandboxedFrameFocused: (focused: boolean): void => {
    ipcRenderer.send('ui:setSandboxedFrameFocused', focused)
  },
  onRichMarkdownContextCommand: (
    callback: (payload: RichMarkdownContextMenuCommandPayload) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: RichMarkdownContextMenuCommandPayload
    ) => callback(payload)
    ipcRenderer.on(richMarkdownContextMenuCommandChannel, listener)
    return () => ipcRenderer.removeListener(richMarkdownContextMenuCommandChannel, listener)
  },
  onFullscreenChanged: (callback: (isFullScreen: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isFullScreen: boolean) =>
      callback(isFullScreen)
    ipcRenderer.on('window:fullscreen-changed', listener)
    return () => ipcRenderer.removeListener('window:fullscreen-changed', listener)
  },
  onWindowWillMove: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('window:will-move', listener)
    return () => ipcRenderer.removeListener('window:will-move', listener)
  },
  onSystemResumed: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('system:resumed', listener)
    return () => ipcRenderer.removeListener('system:resumed', listener)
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
    ipcRenderer.on('window:maximize-changed', listener)
    return () => ipcRenderer.removeListener('window:maximize-changed', listener)
  },
  isWindowActive: (): Promise<boolean> => ipcRenderer.invoke('window:isActive'),
  onWindowActiveChanged: (callback: (active: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, active: boolean) => callback(active)
    ipcRenderer.on('window:active-changed', listener)
    return () => ipcRenderer.removeListener('window:active-changed', listener)
  },
  requestClose: (): void => {
    ipcRenderer.send('window:request-close')
  },
  popupMenu: (): void => {
    ipcRenderer.send('menu:popup')
  },
  openSettings: (): void => {
    ipcRenderer.send('ui:open-settings')
  },
  openWorkspaceBoardPopout: (): Promise<void> => ipcRenderer.invoke('ui:openWorkspaceBoardPopout'),
  dockWorkspaceBoardToMain: (): Promise<void> => ipcRenderer.invoke('ui:dockWorkspaceBoardToMain'),
  onOpenWorkspaceBoard: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('ui:openWorkspaceBoard', listener)
    return () => ipcRenderer.removeListener('ui:openWorkspaceBoard', listener)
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
    ipcRenderer.on('window:close-requested', listener)
    return () => ipcRenderer.removeListener('window:close-requested', listener)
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
