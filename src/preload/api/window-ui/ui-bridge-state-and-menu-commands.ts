import type { MarkdownDocument } from '../../../shared/file-listing/file-document'
import type { BotDeepLinkOutcome } from '../../../shared/bot-deep-link'
import type { BrowserTabCreateRequest } from '../../../shared/browser/workspaces/browser-tab-create-request'
import { ipcRenderer } from 'electron'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { MainKeyInput } from '../../../shared/keybindings/main-key-input'
import type { KeybindingActionId } from '../../../shared/keybindings/types'
import type { PreloadApi } from '../../api-types'
import type {
  RemoteCliBrowserScopeQuery,
  RemoteCliBrowserScopeReply
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { OpenInMainWindowRequest } from '../../../shared/window-ownership/main-window-view-request'

export const uiStateAndMenuCommandsApi = {
  getJiraQuickFilters: () => ipcRenderer.invoke('ui:getJiraQuickFilters'),
  setJiraQuickFilters: (state) => ipcRenderer.invoke('ui:setJiraQuickFilters', state),
  getJiraSavedFilters: () => ipcRenderer.invoke('ui:getJiraSavedFilters'),
  mutateJiraSavedFilters: (mutation) => ipcRenderer.invoke('ui:mutateJiraSavedFilters', mutation),
  get: () => ipcRenderer.invoke('ui:get'),
  set: (args) => ipcRenderer.invoke('ui:set', args),
  setWithAck: (args) => ipcRenderer.invoke('ui:set', args),
  patchActivityMarks: (patch, live) => ipcRenderer.invoke('ui:patchActivityMarks', patch, live),
  recordFeatureInteraction: (id) => ipcRenderer.invoke('ui:recordFeatureInteraction', id),
  onStateChanged: (callback: (ui: PersistedUIState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ui: PersistedUIState): void => callback(ui)
    ipcRenderer.on('ui:stateChanged', listener)
    return () => ipcRenderer.removeListener('ui:stateChanged', listener)
  },
  onOpenSettings: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openSettings', listener)
    return () => ipcRenderer.removeListener('ui:openSettings', listener)
  },
  onOpenMobilePairing: (callback: (payload: { environmentId?: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { environmentId?: string }) =>
      callback(payload ?? {})
    ipcRenderer.on('ui:openMobilePairing', listener)
    return () => ipcRenderer.removeListener('ui:openMobilePairing', listener)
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
    ipcRenderer.on('ui:openMainView', listener)
    return () => ipcRenderer.removeListener('ui:openMainView', listener)
  },
  consumePendingOpenMainView: (): Promise<OpenInMainWindowRequest | null> =>
    ipcRenderer.invoke('ui:consumePendingOpenMainView'),
  onQuitAndStopAllSessions: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:quitAndStopAllSessions', listener)
    return () => ipcRenderer.removeListener('ui:quitAndStopAllSessions', listener)
  },
  consumePendingQuitAndStopAllSessions: (): Promise<boolean> =>
    ipcRenderer.invoke('ui:consumePendingQuitAndStopAllSessions'),
  quitAfterStoppingAllSessions: (): Promise<boolean> =>
    ipcRenderer.invoke('ui:quitAfterStoppingAllSessions'),
  onOpenSkillShare: (callback: (shareId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, shareId: string): void => callback(shareId)
    ipcRenderer.on('ui:openSkillShare', listener)
    return () => ipcRenderer.removeListener('ui:openSkillShare', listener)
  },
  consumePendingSkillShare: (): Promise<string | null> =>
    ipcRenderer.invoke('ui:consumePendingSkillShare'),
  onBotLinkPending: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('ui:botLinkPending', listener)
    return () => ipcRenderer.removeListener('ui:botLinkPending', listener)
  },
  consumePendingBotLink: (): Promise<BotDeepLinkOutcome | null> =>
    ipcRenderer.invoke('ui:consumePendingBotLink'),
  onOpenPluginInstallLink: (callback: (link: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, link: string): void => callback(link)
    ipcRenderer.on('ui:openPluginInstallLink', listener)
    return () => ipcRenderer.removeListener('ui:openPluginInstallLink', listener)
  },
  consumePendingPluginInstallLink: (): Promise<string | null> =>
    ipcRenderer.invoke('ui:consumePendingPluginInstallLink'),
  onOpenMarkdownFiles: (callback: (documents: MarkdownDocument[]) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, documents: MarkdownDocument[]): void =>
      callback(documents)
    ipcRenderer.on('ui:openMarkdownFiles', listener)
    return () => ipcRenderer.removeListener('ui:openMarkdownFiles', listener)
  },
  consumePendingMarkdownFileOpens: (): Promise<MarkdownDocument[]> =>
    ipcRenderer.invoke('ui:consumePendingMarkdownFileOpens'),
  onOpenSetupGuide: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openSetupGuide', listener)
    return () => ipcRenderer.removeListener('ui:openSetupGuide', listener)
  },
  onOpenFeatureTour: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openFeatureTour', listener)
    return () => ipcRenderer.removeListener('ui:openFeatureTour', listener)
  },
  onOpenCrashReport: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openCrashReport', listener)
    return () => ipcRenderer.removeListener('ui:openCrashReport', listener)
  },
  onToggleLeftSidebar: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:toggleLeftSidebar', listener)
    return () => ipcRenderer.removeListener('ui:toggleLeftSidebar', listener)
  },
  onToggleRightSidebar: (
    callback: (options?: { preferBrowserAddressBar?: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      options?: { preferBrowserAddressBar?: boolean }
    ) => callback(options)
    ipcRenderer.on('ui:toggleRightSidebar', listener)
    return () => ipcRenderer.removeListener('ui:toggleRightSidebar', listener)
  },
  onToggleWorktreePalette: (callback: (options?: { openOnly?: boolean }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, options?: { openOnly?: boolean }) =>
      callback(options)
    ipcRenderer.on('ui:toggleWorktreePalette', listener)
    return () => ipcRenderer.removeListener('ui:toggleWorktreePalette', listener)
  },
  onToggleFloatingTerminal: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:toggleFloatingTerminal', listener)
    return () => ipcRenderer.removeListener('ui:toggleFloatingTerminal', listener)
  },
  onTerminalShortcutCaptured: (
    callback: (data: { actionId: KeybindingActionId }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { actionId: KeybindingActionId }) =>
      callback(data)
    ipcRenderer.on('ui:terminalShortcutCaptured', listener)
    return () => ipcRenderer.removeListener('ui:terminalShortcutCaptured', listener)
  },
  onToggleQuickOpen: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:toggleQuickOpen', listener)
    return () => ipcRenderer.removeListener('ui:toggleQuickOpen', listener)
  },
  onToggleQuickCommandsMenu: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:toggleQuickCommandsMenu', listener)
    return () => ipcRenderer.removeListener('ui:toggleQuickCommandsMenu', listener)
  },
  onOpenNewWorkspace: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openNewWorkspace', listener)
    return () => ipcRenderer.removeListener('ui:openNewWorkspace', listener)
  },
  onOpenWorkspaceBoard: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openWorkspaceBoard', listener)
    return () => ipcRenderer.removeListener('ui:openWorkspaceBoard', listener)
  },
  onOpenTasks: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:openTasks', listener)
    return () => ipcRenderer.removeListener('ui:openTasks', listener)
  },
  onToggleAgentDashboard: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('ui:toggleAgentDashboard', listener)
    return () => ipcRenderer.removeListener('ui:toggleAgentDashboard', listener)
  },
  onJumpToWorktreeIndex: (callback: (index: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, index: number) => callback(index)
    ipcRenderer.on('ui:jumpToWorktreeIndex', listener)
    return () => ipcRenderer.removeListener('ui:jumpToWorktreeIndex', listener)
  },
  onJumpToTabIndex: (callback: (index: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, index: number) => callback(index)
    ipcRenderer.on('ui:jumpToTabIndex', listener)
    return () => ipcRenderer.removeListener('ui:jumpToTabIndex', listener)
  },
  onMainKeyInput: (callback: (input: MainKeyInput) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, input: MainKeyInput) => callback(input)
    ipcRenderer.on('ui:mainKeyInput', listener)
    return () => ipcRenderer.removeListener('ui:mainKeyInput', listener)
  },
  onWorktreeHistoryNavigate: (callback: (direction: 'back' | 'forward') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, direction: 'back' | 'forward') =>
      callback(direction)
    ipcRenderer.on('ui:worktreeHistoryNavigate', listener)
    return () => ipcRenderer.removeListener('ui:worktreeHistoryNavigate', listener)
  },
  onRequestTabCreate: (callback: (data: BrowserTabCreateRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserTabCreateRequest) =>
      callback(data)
    ipcRenderer.on('browser:requestTabCreate', listener)
    return () => ipcRenderer.removeListener('browser:requestTabCreate', listener)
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
    ipcRenderer.on('browser:requestRemoteCliScope', listener)
    return () => ipcRenderer.removeListener('browser:requestRemoteCliScope', listener)
  },
  replyRemoteCliBrowserScope: (reply: RemoteCliBrowserScopeReply): void => {
    ipcRenderer.send('browser:remoteCliScopeReply', reply)
  }
} satisfies Partial<PreloadApi['ui']>
