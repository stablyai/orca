import type { AgentCliAutoUpdateState } from '../../../shared/updater/agent-cli-update-mode'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PerfNoticeId } from '../../../shared/perf-notices/perf-notice-settings'
import type {
  TerminalConfigImportPreview,
  TerminalConfigImportSource
} from '../../../shared/terminal/appearance/terminal-config-import-preview'
import type {
  WarpThemeImportPreview,
  WarpThemeImportSource
} from '../../../shared/terminal-themes/terminal-custom-themes'
import type { PreloadApi } from '../../api-types'
import type { AgentHookRowState } from './settings-api'
import {
  AGENT_HOOK_NOTICE_ACK,
  AGENT_HOOK_NOTICE_CHANNEL,
  type AgentHookNotice
} from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'

export const settingsApi = {
  get: () => ipcRenderer.invoke('settings:get'),

  getSync: () => ipcRenderer.sendSync('settings:get-sync'),

  set: (args: Record<string, unknown>) => ipcRenderer.invoke('settings:set', args),

  setPerfNoticeOff: (args: { id: PerfNoticeId; off: boolean }) =>
    ipcRenderer.invoke('settings:set-perf-notice-off', args),

  setAgentHookEnabled: (args: {
    agent: string
    enabled: boolean
    retry?: boolean
  }): Promise<void> => ipcRenderer.invoke('settings:set-agent-hook-enabled', args),

  getAgentHookRows: (agents: string[]): Promise<AgentHookRowState[]> =>
    ipcRenderer.invoke('settings:get-agent-hook-rows', agents),

  onAgentHookOutcomes: (
    callback: (agents: string[], row?: AgentHookRowState) => void
  ): (() => void) => {
    const unsubscribe = subscribeToIpc(
      'agentHooks:outcomes',
      (_event: Electron.IpcRendererEvent, agents: string[], row?: AgentHookRowState) =>
        callback(agents, row)
    )
    ipcRenderer.send('agentHooks:watchOutcomes', true)
    return () => {
      unsubscribe()
      ipcRenderer.send('agentHooks:watchOutcomes', false)
    }
  },

  onAgentHookNotice: (callback: (notice: AgentHookNotice) => void): (() => void) =>
    subscribeToIpc(
      AGENT_HOOK_NOTICE_CHANNEL,
      (_event: Electron.IpcRendererEvent, notice: AgentHookNotice) => {
        callback(notice)
        if (notice.kind === 'on' && notice.noticeId) {
          ipcRenderer.send(AGENT_HOOK_NOTICE_ACK, notice.noticeId)
        }
      }
    ),

  setActiveRuntimeEnvironmentPreference: (args: { environmentId: string | null }) =>
    ipcRenderer.invoke('settings:set-active-runtime-environment-preference', args),

  updatePRBotAuthorOverride: (args: { author: string; isBot: boolean }) =>
    ipcRenderer.invoke('settings:update-pr-bot-author-override', args),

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
  claimPrompt: (): Promise<{ claimed: boolean }> =>
    ipcRenderer.invoke('agentCliAutoUpdate:claimPrompt'),
  onChanged: (callback: (state: AgentCliAutoUpdateState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AgentCliAutoUpdateState) =>
      callback(state)
    return subscribeToIpc('agentCliAutoUpdate:changed', listener)
  }
}
