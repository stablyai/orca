import { sleepingMailUiApi } from './ui-sleeping-mail-api'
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
import type { PreloadApi } from '../../api-types'
import {
  createClipboardWriteSequence,
  type ClipboardWriteSequenceSnapshot
} from '../../../shared/clipboard/clipboard-write-sequence'
import { readTerminalClipboardWriteFailureReason } from '../../../shared/clipboard/terminal-clipboard-write-failure'

// Main relays each window's landed writes to the app window, so a popout copy also outranks a terminal retry.
const clipboardWrites = createClipboardWriteSequence({
  onLocalWriteLanded: () => ipcRenderer.send('clipboard:windowWrote')
})
// Copies the bridge never sees: Chromium editing in this document, and native copies main runs for guests.
// The build's sandboxed preload check has a bare window stub; skip listeners where none exist.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('copy', () => clipboardWrites.advance(), true)
  window.addEventListener('cut', () => clipboardWrites.advance(), true)
}
ipcRenderer.on('clipboard:nativeWrite', () => clipboardWrites.advanceFromOtherWindow())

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
    clipboardWrites.track(() => ipcRenderer.invoke('clipboard:writeText', text)),
  /** For a secret: cleared from the clipboard after a minute if it's still there. */
  writeSecretClipboardText: (text: string): Promise<{ clearsLater: boolean }> =>
    clipboardWrites.track(() => ipcRenderer.invoke('clipboard:writeSecretText', text)),
  writeTerminalClipboardText: (text: string): Promise<void> =>
    clipboardWrites.track(
      () => ipcRenderer.invoke('clipboard:writeTerminalText', text),
      undefined,
      // Windows wrote the text but could not read it back; it may be on the clipboard.
      (error) => readTerminalClipboardWriteFailureReason(error) === 'unconfirmed'
    ),
  getClipboardWriteSequence: (): ClipboardWriteSequenceSnapshot => clipboardWrites.snapshot(),
  /** For copies Orca starts outside the bridge, such as a browser guest's Cut or Copy. */
  noteClipboardWrite: (): void => clipboardWrites.advance(),
  writeSelectionClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:writeSelectionText', text),
  writeClipboardImage: (dataUrl: string): Promise<void> =>
    clipboardWrites.track(() => ipcRenderer.invoke('clipboard:writeImage', dataUrl)),
  performNativePaste: (options?: { mode?: 'paste' | 'paste-and-match-style' }): void => {
    ipcRenderer.send('ui:performNativePaste', {
      mode: options?.mode === 'paste-and-match-style' ? 'paste-and-match-style' : 'paste'
    })
  },
  performNativeSelectionAction: (action: 'copy' | 'select-all'): void => {
    if (action === 'copy') {
      // Fire-and-forget native copy: count it as landed so an older retry never overwrites it.
      clipboardWrites.advance()
    }
    ipcRenderer.send('ui:performNativeSelectionAction', action)
  },
  writeClipboardFile: (
    args:
      | {
          filePath: string
          connectionId?: string | null
        }
      | string
  ): Promise<{ ok: boolean; reason?: string }> =>
    clipboardWrites.track(
      () => ipcRenderer.invoke('clipboard:writeFile', args),
      (result: { ok: boolean }) => result?.ok === true
    ),
  getZoomLevel: (): number => webFrame.getZoomLevel(),
  setZoomLevel: (level: number): void => webFrame.setZoomLevel(level),
  syncTrafficLights: (zoomFactor: number): void =>
    ipcRenderer.send('ui:sync-traffic-lights', zoomFactor),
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
