import type { AgentCliAutoUpdateState } from '../../../shared/updater/agent-cli-update-mode'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { SettingsFileStatus } from '../../../shared/settings/settings-file/settings-file-types'
import type { PerfNoticeId } from '../../../shared/perf-notices/perf-notice-settings'
import type { CheckoutGroupDisplayNameUpdate } from '../../../shared/project/grouping/checkout-group-display-names'
import type {
  TerminalConfigImportPreview,
  TerminalConfigImportSource
} from '../../../shared/terminal/appearance/terminal-config-import-preview'
import type {
  WarpThemeImportPreview,
  WarpThemeImportSource
} from '../../../shared/terminal-themes/terminal-custom-themes'
import type { PreloadApi } from '../../api-types'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookRowState } from './settings-api'
import {
  AGENT_HOOK_NOTICE_CHANNEL,
  type AgentHookEdit,
  type AgentHookNotice
} from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'

export const settingsApi = {
  get: () => ipcRenderer.invoke('settings:get'),

  getSync: () => ipcRenderer.sendSync('settings:get-sync'),

  set: (args: Record<string, unknown>) => ipcRenderer.invoke('settings:set', args),

  setPerfNoticeOff: (args: { id: PerfNoticeId; off: boolean }) =>
    ipcRenderer.invoke('settings:set-perf-notice-off', args),

  setCheckoutGroupDisplayName: (args: CheckoutGroupDisplayNameUpdate) =>
    ipcRenderer.invoke('settings:set-checkout-group-display-name', args),

  setAgentHookEnabled: (args: AgentHookEdit): Promise<AgentHookInstallStatus[]> =>
    ipcRenderer.invoke('settings:set-agent-hook-enabled', args),

  getAgentHookRows: (agents: string[]): Promise<AgentHookRowState[]> =>
    ipcRenderer.invoke('settings:get-agent-hook-rows', agents),

  onAgentHooksChanged: (callback: () => void): (() => void) =>
    subscribeToIpc('agentHooks:changed', () => callback()),

  onAgentHookNotice: (callback: (notice: AgentHookNotice) => void): (() => void) =>
    subscribeToIpc(
      AGENT_HOOK_NOTICE_CHANNEL,
      (_event: Electron.IpcRendererEvent, notice: AgentHookNotice) => callback(notice)
    ),

  setActiveRuntimeEnvironmentPreference: (args: { environmentId: string | null }) =>
    ipcRenderer.invoke('settings:set-active-runtime-environment-preference', args),

  updatePRBotAuthorOverride: (args: { author: string; isBot: boolean }) =>
    ipcRenderer.invoke('settings:update-pr-bot-author-override', args),

  getFileStatus: (args?: { create?: boolean }): Promise<SettingsFileStatus | null> =>
    ipcRenderer.invoke('settings:file-status', args),

  onFileStatusChanged: (callback: (status: SettingsFileStatus) => void): (() => void) =>
    subscribeToIpc('settings:file-status-changed', (_event, status: SettingsFileStatus) =>
      callback(status)
    ),

  listFonts: (): Promise<string[]> => ipcRenderer.invoke('settings:listFonts'),

  previewGhosttyImport: (
    source?: TerminalConfigImportSource
  ): Promise<TerminalConfigImportPreview> =>
    ipcRenderer.invoke('settings:previewGhosttyImport', source),

  previewKittyImport: (source?: TerminalConfigImportSource): Promise<TerminalConfigImportPreview> =>
    ipcRenderer.invoke('settings:previewKittyImport', source),

  previewWarpThemeImport: (source: WarpThemeImportSource): Promise<WarpThemeImportPreview> =>
    ipcRenderer.invoke('settings:previewWarpThemeImport', source),

  onChanged: (callback: (updates: Record<string, unknown>) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, updates: Record<string, unknown>): void =>
      callback(updates)
    return subscribeToIpc('settings:changed', listener)
  }
} satisfies PreloadApi['settings']

export const agentCliAutoUpdateApi = {
  getState: (): Promise<AgentCliAutoUpdateState> =>
    ipcRenderer.invoke('agentCliAutoUpdate:getState'),
  evaluate: (): Promise<void> => ipcRenderer.invoke('agentCliAutoUpdate:evaluate'),
  answerCard: (mode: 'auto' | 'remind'): Promise<{ saved: boolean }> =>
    ipcRenderer.invoke('agentCliAutoUpdate:answerCard', mode),
  onChanged: (callback: (state: AgentCliAutoUpdateState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AgentCliAutoUpdateState) =>
      callback(state)
    return subscribeToIpc('agentCliAutoUpdate:changed', listener)
  }
}
