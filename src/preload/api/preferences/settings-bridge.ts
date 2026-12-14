import type { AgentCliAutoUpdateState } from '../../../shared/updater/agent-cli-update-mode'
import { ipcRenderer } from 'electron'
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

export const settingsApi = {
  get: () => ipcRenderer.invoke('settings:get'),

  getSync: () => ipcRenderer.sendSync('settings:get-sync'),

  set: (args: Record<string, unknown>) => ipcRenderer.invoke('settings:set', args),

  setPerfNoticeOff: (args: { id: PerfNoticeId; off: boolean }) =>
    ipcRenderer.invoke('settings:set-perf-notice-off', args),

  setCheckoutGroupDisplayName: (args: CheckoutGroupDisplayNameUpdate) =>
    ipcRenderer.invoke('settings:set-checkout-group-display-name', args),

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
    ipcRenderer.on('settings:changed', listener)
    return () => ipcRenderer.removeListener('settings:changed', listener)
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
    ipcRenderer.on('agentCliAutoUpdate:changed', listener)
    return () => ipcRenderer.removeListener('agentCliAutoUpdate:changed', listener)
  }
}
