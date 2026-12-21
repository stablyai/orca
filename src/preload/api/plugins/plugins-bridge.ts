import { ipcRenderer } from 'electron'
import { subscribePluginPanelPush } from './plugin-panel-push-bridge'
import type {
  PluginFrameEntry,
  PluginFrameTheme
} from '../../../shared/plugins/frames/plugin-frame-bridge'
import type { PluginHostCallOutcome } from '../../../shared/plugins/frames/plugin-protocol'
import type { PluginConsentRequest } from '../../../shared/plugins/approval/plugin-consent-request'
import {
  PLUGIN_SETTINGS_CHANGED_CHANNEL,
  type PluginChangeEvent,
  type PluginSettingsChangedEvent
} from '../../../shared/plugins/events/plugin-change-event'
import {
  PLUGIN_STATUS_BAR_CHANGED_CHANNEL,
  type PluginStatusBarOverrides
} from '../../../shared/plugins/contributions/plugin-status-bar-state'
import {
  FACTORY_WORKER_CHAT_CHANNELS,
  type FactoryWorkerPane
} from '../../../shared/factory-workers/factory-worker-chat'
import {
  PLUGIN_OPEN_HTTP_LINK_CHANNEL,
  PLUGIN_VIEW_REPLY_CHANNEL,
  PLUGIN_VIEW_REQUEST_CHANNEL,
  type PluginLinkClick,
  type PluginOpenHttpLinkRequest,
  type PluginViewRequest
} from '../../../shared/plugins/view/plugin-view-protocol'
import type {
  PluginAutoUpdateEvent,
  PluginHostInstallResult,
  PluginHostInstallSource,
  PluginHostLogLine
} from './plugin-host-api'
import type { PluginHostListEntry } from '../../../shared/plugins/plugin-list-entry'
import type { PreloadApi } from '../../api-types'

export const pluginsApi = {
  list: (): Promise<PluginHostListEntry[]> => ipcRenderer.invoke('plugins:list'),
  listLanguagePacks: () => ipcRenderer.invoke('plugins:listLanguagePacks'),
  listThemes: () => ipcRenderer.invoke('plugins:listThemes'),
  listTerminalThemes: () => ipcRenderer.invoke('plugins:listTerminalThemes'),
  listIconThemes: () => ipcRenderer.invoke('plugins:listIconThemes'),
  loadIconTheme: (id) => ipcRenderer.invoke('plugins:loadIconTheme', id),
  listSyntaxes: () => ipcRenderer.invoke('plugins:listSyntaxes'),
  loadSyntax: (id) => ipcRenderer.invoke('plugins:loadSyntax', id),
  consent: (args: PluginConsentRequest): Promise<PluginHostListEntry[]> =>
    ipcRenderer.invoke('plugins:consent', args),
  setEnabled: (args: { pluginKey: string; enabled: boolean }): Promise<PluginHostListEntry[]> =>
    ipcRenderer.invoke('plugins:setEnabled', args),
  readPanelEntry: (args: {
    pluginKey: string
    panelId: string
    theme?: PluginFrameTheme
  }): Promise<PluginFrameEntry | null> => ipcRenderer.invoke('plugins:readPanelEntry', args),
  readCustomEditorEntry: (args: {
    pluginKey: string
    editorId: string
    theme?: PluginFrameTheme
  }): Promise<PluginFrameEntry | null> => ipcRenderer.invoke('plugins:readCustomEditorEntry', args),
  readNewFileTemplate: (args: { pluginKey: string; newFileId: string }): Promise<string | null> =>
    ipcRenderer.invoke('plugins:readNewFileTemplate', args),
  invokeCommand: (args: {
    pluginKey: string
    commandId: string
    args?: unknown
    timeoutMs?: number
  }) => ipcRenderer.invoke('plugins:invokeCommand', args),
  panelAction: (args: {
    sessionToken: string
    action: string
    params?: unknown
    click?: PluginLinkClick
  }): Promise<PluginHostCallOutcome> => ipcRenderer.invoke('plugins:panelAction', args),
  panelState: (args) => ipcRenderer.invoke('plugins:panelState', args),
  subscribePanelPush: subscribePluginPanelPush,
  getSettings: (args) => ipcRenderer.invoke('plugins:getSettings', args),
  setSetting: (args) => ipcRenderer.invoke('plugins:setSetting', args),
  panelImage: (args) => ipcRenderer.invoke('plugins:panelImage', args),
  resolveGitSource: (args) => ipcRenderer.invoke('plugins:resolveGitSource', args),
  install: (source: PluginHostInstallSource): Promise<PluginHostInstallResult> =>
    ipcRenderer.invoke('plugins:install', source),
  listMarketplaces: (args) => ipcRenderer.invoke('plugins:listMarketplaces', args),
  addMarketplace: (source) => ipcRenderer.invoke('plugins:addMarketplace', source),
  removeMarketplace: (args) => ipcRenderer.invoke('plugins:removeMarketplace', args),
  refreshMarketplaces: (args = {}) => ipcRenderer.invoke('plugins:refreshMarketplaces', args),
  listMarketplacePlugins: (args) => ipcRenderer.invoke('plugins:listMarketplacePlugins', args),
  suggestForFileType: (fileType, purpose) =>
    ipcRenderer.invoke('plugins:suggestForFileType', fileType, purpose),
  previewMarketplacePlugin: (args) => ipcRenderer.invoke('plugins:previewMarketplacePlugin', args),
  installMarketplacePlugin: (preview) =>
    ipcRenderer.invoke('plugins:installMarketplacePlugin', preview),
  previewMarketplaceUpdate: (args) => ipcRenderer.invoke('plugins:previewMarketplaceUpdate', args),
  rollbackMarketplacePlugin: (args) =>
    ipcRenderer.invoke('plugins:rollbackMarketplacePlugin', args),
  getRollbackVersion: (args) => ipcRenderer.invoke('plugins:getRollbackVersion', args),
  getInstalledManifest: (args) => ipcRenderer.invoke('plugins:getInstalledManifest', args),
  remove: (args: { pluginKey: string }): Promise<PluginHostListEntry[]> =>
    ipcRenderer.invoke('plugins:remove', args),
  getLogs: (args: { pluginKey: string }): Promise<PluginHostLogLine[]> =>
    ipcRenderer.invoke('plugins:getLogs', args),
  refresh: (): Promise<PluginHostListEntry[]> => ipcRenderer.invoke('plugins:refresh'),
  onChanged: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: PluginChangeEvent): void =>
      callback(change)
    ipcRenderer.on('plugins:changed', listener)
    return () => {
      ipcRenderer.removeListener('plugins:changed', listener)
    }
  },
  onSettingsChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      change: PluginSettingsChangedEvent
    ): void => callback(change)
    ipcRenderer.on(PLUGIN_SETTINGS_CHANGED_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(PLUGIN_SETTINGS_CHANGED_CHANNEL, listener)
    }
  },
  onViewRequest: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request: PluginViewRequest): void =>
      callback(request)
    ipcRenderer.on(PLUGIN_VIEW_REQUEST_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(PLUGIN_VIEW_REQUEST_CHANNEL, listener)
    }
  },
  answerViewRequest: (reply) => ipcRenderer.send(PLUGIN_VIEW_REPLY_CHANNEL, reply),
  onOpenHttpLink: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: PluginOpenHttpLinkRequest
    ): void => callback(request)
    ipcRenderer.on(PLUGIN_OPEN_HTTP_LINK_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(PLUGIN_OPEN_HTTP_LINK_CHANNEL, listener)
    }
  },
  getAutoUpdateState: () => ipcRenderer.invoke('plugins:getAutoUpdateState'),
  takeRequiredPluginFailures: () => ipcRenderer.invoke('plugins:takeRequiredPluginFailures'),
  takeUpdateReviewNotices: () => ipcRenderer.invoke('plugins:takeUpdateReviewNotices'),
  getInstallCounts: () => ipcRenderer.invoke('plugins:getInstallCounts'),
  onInstallCountsChanged: (callback): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('plugins:installCountsChanged', listener)
    return () => {
      ipcRenderer.removeListener('plugins:installCountsChanged', listener)
    }
  },
  statusBarState: () => ipcRenderer.invoke('plugins:statusBarState'),
  editorSaveHook: (event) => ipcRenderer.invoke('plugins:editorSaveHook', event),
  onStatusBarChanged: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, overrides: PluginStatusBarOverrides) =>
      callback(overrides)
    ipcRenderer.on(PLUGIN_STATUS_BAR_CHANGED_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(PLUGIN_STATUS_BAR_CHANGED_CHANNEL, listener)
    }
  },
  onAutoUpdateChanged: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: PluginAutoUpdateEvent): void =>
      callback(change)
    ipcRenderer.on('plugins:autoUpdateChanged', listener)
    return () => {
      ipcRenderer.removeListener('plugins:autoUpdateChanged', listener)
    }
  },
  listFactoryWorkerChats: () => ipcRenderer.invoke(FACTORY_WORKER_CHAT_CHANNELS.list),
  sendFactoryWorkerMessage: (args) => ipcRenderer.invoke(FACTORY_WORKER_CHAT_CHANNELS.send, args),
  onFactoryWorkerChatOpened: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pane: FactoryWorkerPane): void =>
      callback(pane)
    ipcRenderer.on(FACTORY_WORKER_CHAT_CHANNELS.opened, listener)
    return () => {
      ipcRenderer.removeListener(FACTORY_WORKER_CHAT_CHANNELS.opened, listener)
    }
  }
} satisfies PreloadApi['plugins']
