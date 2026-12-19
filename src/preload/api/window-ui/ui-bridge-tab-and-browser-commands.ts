import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import { admitCloseActiveTabPayload } from '../../renderer/window-commands/close-active-tab-payload-admission'
import type { CloseActiveTabPayload } from './ui-command-event-api'
import type {
  BrowserHistoryNavigateCommand,
  BrowserPageCommandTarget,
  BrowserPageTabShortcut
} from '../../../shared/browser/guest-lifecycle/browser-page-command-target'
import type { BrowserPageZoomCommand } from '../../../shared/browser/site-settings/browser-page-zoom'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '../../../shared/worktree/creation/launch-types'
import { browserFindSubscriptions } from '../../renderer/renderer-runtime'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { PhysicalModifierToken } from '../../../shared/keybindings/types'
import type { PreloadApi } from '../../api-types'

export const uiTabAndBrowserCommandsApi = {
  onRequestTabSetProfile: (
    callback: (data: {
      requestId: string
      browserPageId: string
      profileId: string
      sessionPartition?: string
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        requestId: string
        browserPageId: string
        profileId: string
        sessionPartition?: string
      }
    ) => callback(data)
    return subscribeToIpc('browser:requestTabSetProfile', listener)
  },
  replyTabSetProfile: (reply: { requestId: string; error?: string }): void => {
    ipcRenderer.send('browser:tabSetProfileReply', reply)
  },
  onRequestTabClose: (
    callback: (data: {
      requestId: string
      tabId: string | null
      worktreeId?: string
      allowClientHosted?: boolean
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        requestId: string
        tabId: string | null
        worktreeId?: string
        allowClientHosted?: boolean
      }
    ) => callback(data)
    return subscribeToIpc('browser:requestTabClose', listener)
  },
  replyTabClose: (reply: {
    requestId: string
    error?: string
    code?: 'browser_tab_not_found'
  }): void => {
    ipcRenderer.send('browser:tabCloseReply', reply)
  },
  onBrowserPageTabShortcut: (callback: (input: BrowserPageTabShortcut) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, input: BrowserPageTabShortcut) =>
      callback(input)
    return subscribeToIpc('ui:browserPageTabShortcut', listener)
  },
  onToggleProjectsCollapse: (callback: () => void): (() => void) => {
    const listener = () => callback()
    return subscribeToIpc('ui:toggleProjectsCollapse', listener)
  },
  onFocusBrowserAddressBar: (
    callback: (target: BrowserPageCommandTarget) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: BrowserPageCommandTarget) =>
      callback(target)
    return subscribeToIpc('ui:focusBrowserAddressBar', listener)
  },
  onShowBrowserHistory: (callback: (target: BrowserPageCommandTarget) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: BrowserPageCommandTarget) =>
      callback(target)
    return subscribeToIpc('ui:showBrowserHistory', listener)
  },
  onFindInBrowserPage: browserFindSubscriptions.subscribe,
  onReloadBrowserPage: (callback: (target: BrowserPageCommandTarget) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: BrowserPageCommandTarget) =>
      callback(target)
    return subscribeToIpc('ui:reloadBrowserPage', listener)
  },
  onBrowserHistoryNavigate: (
    callback: (command: BrowserHistoryNavigateCommand) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: BrowserHistoryNavigateCommand) =>
      callback(command)
    return subscribeToIpc('ui:browserHistoryNavigate', listener)
  },
  onBrowserPagePointerDown: (
    callback: (target: BrowserPageCommandTarget) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: BrowserPageCommandTarget) =>
      callback(target)
    return subscribeToIpc('ui:browserPagePointerDown', listener)
  },
  onZoomBrowserPage: (callback: (command: BrowserPageZoomCommand) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: BrowserPageZoomCommand) =>
      callback(command)
    return subscribeToIpc('ui:zoomBrowserPage', listener)
  },
  onScrollBrowserPage: (
    callback: (event: { browserPageId: string; deltaX: number; deltaY: number }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { browserPageId: string; deltaX: number; deltaY: number }
    ) => callback(payload)
    return subscribeToIpc('ui:scrollBrowserPage', listener)
  },
  onHardReloadBrowserPage: (callback: (target: BrowserPageCommandTarget) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: BrowserPageCommandTarget) =>
      callback(target)
    return subscribeToIpc('ui:hardReloadBrowserPage', listener)
  },
  onCloseActiveTab: (callback: (payload?: CloseActiveTabPayload) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload?: unknown): void => {
      const admitted = admitCloseActiveTabPayload(payload)
      if (admitted.kind === 'legacy') {
        callback()
      } else if (admitted.kind === 'source') {
        callback(admitted.payload)
      }
    }
    return subscribeToIpc('ui:closeActiveTab', listener)
  },
  onSelectFloatingIndex: (callback: (payload: { index: number }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { index: number }) =>
      callback(payload)
    return subscribeToIpc('ui:selectFloatingIndex', listener)
  },
  onSwitchRecentTab: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:switchRecentTab', listener)
  },
  onCtrlTabKeyDown: (callback: (data: { shiftKey: boolean }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { shiftKey: boolean }) =>
      callback(data)
    return subscribeToIpc('ui:ctrlTabKeyDown', listener)
  },
  onCtrlTabKeyUp: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:ctrlTabKeyUp', listener)
  },
  onToggleStatusBar: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:toggleStatusBar', listener)
  },
  onMoveActiveTabToNewWindow: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:moveActiveTabToNewWindow', listener)
  },
  onExportPdfRequested: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('export:requestPdf', listener)
  },
  onAppMenuPaste: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:appMenuPaste', listener)
  },
  onAppMenuSelectionAction: (callback: (action: 'copy' | 'select-all') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: 'copy' | 'select-all'): void =>
      callback(action)
    return subscribeToIpc('ui:appMenuSelectionAction', listener)
  },
  onEditableContextPaste: (callback: (data: { plainTextOnly: boolean }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { plainTextOnly: boolean }): void =>
      callback({ plainTextOnly: data?.plainTextOnly === true })
    return subscribeToIpc('ui:editableContextPaste', listener)
  },
  onDictationKeyDown: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:dictationKeyDown', listener)
  },
  onDictationHoldStart: (
    callback: (data: { modifier: PhysicalModifierToken }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { modifier: PhysicalModifierToken }
    ): void => {
      if (data?.modifier) {
        callback(data)
      }
    }
    return subscribeToIpc('ui:dictationHoldStart', listener)
  },
  onActivateWorktree: (
    callback: (data: {
      repoId?: string
      worktreeId: string
      executionHostId?: ExecutionHostId
      tabId?: string
      portUrl?: string
      revealFolderPath?: string
      setup?: WorktreeSetupLaunch
      startup?: { command: string; env?: Record<string, string> }
      defaultTabs?: WorktreeDefaultTabsLaunch
      providesInitialSurface?: boolean
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        repoId?: string
        worktreeId: string
        executionHostId?: ExecutionHostId
        tabId?: string
        portUrl?: string
        revealFolderPath?: string
        setup?: WorktreeSetupLaunch
        startup?: { command: string; env?: Record<string, string> }
        defaultTabs?: WorktreeDefaultTabsLaunch
        providesInitialSurface?: boolean
      }
    ) => callback(data)
    return subscribeToIpc('ui:activateWorktree', listener)
  }
} satisfies Partial<PreloadApi['ui']>
