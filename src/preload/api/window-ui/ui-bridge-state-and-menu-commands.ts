import type { ProjectFoldsRequest } from '#shared/window-ownership/project-folds'
import type { MarkdownDocument } from '../../../shared/file-listing/file-document'
import type { BotDeepLinkOutcome } from '../../../shared/bot-deep-link'
import type { BrowserTabCreateRequest } from '../../../shared/browser/workspaces/browser-tab-create-request'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { KeybindingActionId } from '../../../shared/keybindings/types'
import type { PreloadApi } from '../../api-types'
import type {
  RemoteCliBrowserScopeQuery,
  RemoteCliBrowserScopeReply
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { OpenInMainWindowRequest } from '../../../shared/window-ownership/main-window-view-request'

// Keep commit order only while replies overlap. A click retires earlier writes to its own key.
const pendingFolds = new Map<string, { key: string | null; revision: number }>()

export const uiStateAndMenuCommandsApi = {
  getJiraQuickFilters: () => ipcRenderer.invoke('ui:getJiraQuickFilters'),
  setJiraQuickFilters: (state) => ipcRenderer.invoke('ui:setJiraQuickFilters', state),
  getJiraSavedFilters: () => ipcRenderer.invoke('ui:getJiraSavedFilters'),
  mutateJiraSavedFilters: (mutation) => ipcRenderer.invoke('ui:mutateJiraSavedFilters', mutation),
  get: () => ipcRenderer.invoke('ui:get'),
  projectFolds: async (requestId, keys) => {
    const pending = { key: keys[0] ?? null, revision: 0 }
    pendingFolds.set(requestId, pending)
    try {
      const revision: number | undefined = await ipcRenderer.invoke(
        'ui:projectFolds',
        requestId,
        keys
      )
      if (!revision || !pendingFolds.has(requestId) || revision <= pending.revision) {
        return false
      }
      for (const other of pendingFolds.values()) {
        if (other.key === pending.key) {
          other.revision = revision
        }
      }
      return true
    } finally {
      pendingFolds.delete(requestId)
    }
  },
  set: (args, foldChange) => {
    if (foldChange === 'groupBy') {
      pendingFolds.clear()
    } else if (args.collapsedGroups) {
      for (const [id, { key }] of pendingFolds) {
        if (!foldChange || (key && foldChange.includes(key))) {
          pendingFolds.delete(id)
        }
      }
    }
    return foldChange
      ? ipcRenderer.invoke('ui:set', args, foldChange)
      : ipcRenderer.invoke('ui:set', args)
  },
  onProjectFolds: (read) =>
    subscribeToIpc(
      'ui:requestProjectFolds',
      (_event: Electron.IpcRendererEvent, request: ProjectFoldsRequest) => {
        const reply = () =>
          ipcRenderer.send('ui:projectFoldsReply', { requestId: request.requestId })
        void read(request).then(reply, reply)
      }
    ),
  setWithAck: (args) => ipcRenderer.invoke('ui:set', args),
  patchActivityMarks: (patch, live) => ipcRenderer.invoke('ui:patchActivityMarks', patch, live),
  recordFeatureInteraction: (id) => ipcRenderer.invoke('ui:recordFeatureInteraction', id),
  onStateChanged: (callback: (ui: PersistedUIState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ui: PersistedUIState): void => callback(ui)
    return subscribeToIpc('ui:stateChanged', listener)
  },
  onOpenSettings: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openSettings', listener)
  },
  onOpenMobilePairing: (callback: (payload: { environmentId?: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { environmentId?: string }) =>
      callback(payload ?? {})
    return subscribeToIpc('ui:openMobilePairing', listener)
  },
  consumePendingOpenMobilePairing: (): Promise<{ environmentId?: string } | null> =>
    ipcRenderer.invoke('ui:consumePendingOpenMobilePairing'),
  consumePendingOpenSettings: (): Promise<boolean> =>
    ipcRenderer.invoke('ui:consumePendingOpenSettings'),
  openInMainWindow: (request: OpenInMainWindowRequest): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ui:openInMainWindow', request),
  onOpenMainView: (callback: (request: OpenInMainWindowRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request: OpenInMainWindowRequest): void =>
      callback(request)
    return subscribeToIpc('ui:openMainView', listener)
  },
  consumePendingOpenMainView: (): Promise<OpenInMainWindowRequest | null> =>
    ipcRenderer.invoke('ui:consumePendingOpenMainView'),
  onQuitAndStopAllSessions: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:quitAndStopAllSessions', listener)
  },
  consumePendingQuitAndStopAllSessions: (): Promise<boolean> =>
    ipcRenderer.invoke('ui:consumePendingQuitAndStopAllSessions'),
  quitAfterStoppingAllSessions: (): Promise<boolean> =>
    ipcRenderer.invoke('ui:quitAfterStoppingAllSessions'),
  onOpenSkillShare: (callback: (shareId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, shareId: string): void => callback(shareId)
    return subscribeToIpc('ui:openSkillShare', listener)
  },
  consumePendingSkillShare: (): Promise<string | null> =>
    ipcRenderer.invoke('ui:consumePendingSkillShare'),
  onBotLinkPending: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('ui:botLinkPending', listener)
  },
  consumePendingBotLink: (): Promise<BotDeepLinkOutcome | null> =>
    ipcRenderer.invoke('ui:consumePendingBotLink'),
  onOpenPluginInstallLink: (callback: (link: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, link: string): void => callback(link)
    return subscribeToIpc('ui:openPluginInstallLink', listener)
  },
  consumePendingPluginInstallLink: (): Promise<string | null> =>
    ipcRenderer.invoke('ui:consumePendingPluginInstallLink'),
  onOpenMarkdownFiles: (callback: (documents: MarkdownDocument[]) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, documents: MarkdownDocument[]): void =>
      callback(documents)
    return subscribeToIpc('ui:openMarkdownFiles', listener)
  },
  consumePendingMarkdownFileOpens: (): Promise<MarkdownDocument[]> =>
    ipcRenderer.invoke('ui:consumePendingMarkdownFileOpens'),
  onOpenSetupGuide: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openSetupGuide', listener)
  },
  onOpenFeatureTour: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openFeatureTour', listener)
  },
  onOpenCrashReport: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openCrashReport', listener)
  },
  onToggleLeftSidebar: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:toggleLeftSidebar', listener)
  },
  onToggleRightSidebar: (
    callback: (options?: { preferBrowserAddressBar?: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      options?: { preferBrowserAddressBar?: boolean }
    ) => callback(options)
    return subscribeToIpc('ui:toggleRightSidebar', listener)
  },
  onToggleWorktreePalette: (callback: (options?: { openOnly?: boolean }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, options?: { openOnly?: boolean }) =>
      callback(options)
    return subscribeToIpc('ui:toggleWorktreePalette', listener)
  },
  onToggleFloatingTerminal: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:toggleFloatingTerminal', listener)
  },
  onWindowShortcutConsumed: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:windowShortcutConsumed', listener)
  },
  onTerminalShortcutCaptured: (
    callback: (data: { actionId: KeybindingActionId }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { actionId: KeybindingActionId }) =>
      callback(data)
    return subscribeToIpc('ui:terminalShortcutCaptured', listener)
  },
  onToggleQuickOpen: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:toggleQuickOpen', listener)
  },
  onToggleQuickCommandsMenu: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:toggleQuickCommandsMenu', listener)
  },
  onOpenNewWorkspace: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openNewWorkspace', listener)
  },
  onOpenWorkspaceBoard: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openWorkspaceBoard', listener)
  },
  onOpenTasks: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:openTasks', listener)
  },
  onToggleAgentDashboard: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('ui:toggleAgentDashboard', listener)
  },
  onJumpToWorktreeIndex: (callback: (index: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, index: number) => callback(index)
    return subscribeToIpc('ui:jumpToWorktreeIndex', listener)
  },
  onJumpToTabIndex: (callback: (index: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, index: number) => callback(index)
    return subscribeToIpc('ui:jumpToTabIndex', listener)
  },
  onWorktreeHistoryNavigate: (callback: (direction: 'back' | 'forward') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, direction: 'back' | 'forward') =>
      callback(direction)
    return subscribeToIpc('ui:worktreeHistoryNavigate', listener)
  },
  onRequestTabCreate: (callback: (data: BrowserTabCreateRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserTabCreateRequest) =>
      callback(data)
    return subscribeToIpc('browser:requestTabCreate', listener)
  },
  replyTabCreate: (reply: { requestId: string; browserPageId?: string; error?: string }): void => {
    ipcRenderer.send('browser:tabCreateReply', reply)
  },
  browserTabRequestsReady: (): void => {
    ipcRenderer.send('browser:tabRequestsReady')
  },
  onRequestRemoteCliBrowserScope: (
    callback: (data: RemoteCliBrowserScopeQuery) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: RemoteCliBrowserScopeQuery) =>
      callback(data)
    return subscribeToIpc('browser:requestRemoteCliScope', listener)
  },
  replyRemoteCliBrowserScope: (reply: RemoteCliBrowserScopeReply): void => {
    ipcRenderer.send('browser:remoteCliScopeReply', reply)
  }
} satisfies Partial<PreloadApi['ui']>
