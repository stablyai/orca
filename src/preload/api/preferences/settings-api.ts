import type { KeybindingActionId, KeybindingFileSnapshot } from '../../../shared/keybindings/types'
import type {
  WarpThemeImportPreview,
  WarpThemeImportSource
} from '../../../shared/terminal-themes/terminal-custom-themes'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PerfNoticeId } from '../../../shared/perf-notices/perf-notice-settings'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type {
  TerminalConfigImportPreview,
  TerminalConfigImportSource
} from '../../../shared/terminal/appearance/terminal-config-import-preview'

export type SettingsApi = {
  get: () => Promise<GlobalSettings>
  /** Blocking IPC for startup decisions that cannot wait for hydration; call sparingly. */
  getSync: () => GlobalSettings | null
  set: (args: Partial<GlobalSettings>) => Promise<GlobalSettings>
  setPerfNoticeOff: (args: { id: PerfNoticeId; off: boolean }) => Promise<void>
  /** Desktop only: one row of the Agent status hooks list. */
  setAgentHookEnabled?: (args: {
    agent: string
    enabled: boolean
    retry?: boolean
  }) => Promise<void>
  getAgentHookInstallFailures?: () => Promise<AgentHookInstallStatus[]>
  onAgentHookInstallFailures?: (
    callback: (failures: AgentHookInstallStatus[]) => void
  ) => () => void
  onAgentHookNotice?: (callback: (notice: AgentHookNotice) => void) => () => void
  setActiveRuntimeEnvironmentPreference: (args: {
    environmentId: string | null
  }) => Promise<GlobalSettings>
  updatePRBotAuthorOverride: (args: { author: string; isBot: boolean }) => Promise<GlobalSettings>
  listFonts: () => Promise<string[]>
  previewGhosttyImport: (
    source?: TerminalConfigImportSource
  ) => Promise<TerminalConfigImportPreview>
  previewKittyImport: (source?: TerminalConfigImportSource) => Promise<TerminalConfigImportPreview>
  previewWarpThemeImport: (source: WarpThemeImportSource) => Promise<WarpThemeImportPreview>
  onChanged: (callback: (updates: Partial<GlobalSettings>) => void) => () => void
}

export type KeybindingsApi = {
  get: () => Promise<KeybindingFileSnapshot>
  ensureFile: () => Promise<KeybindingFileSnapshot>
  setAction: (args: {
    actionId: KeybindingActionId
    bindings: string[] | null
  }) => Promise<KeybindingFileSnapshot>
  reload: () => Promise<KeybindingFileSnapshot>
  openFile: () => Promise<KeybindingFileSnapshot>
  revealFile: () => Promise<KeybindingFileSnapshot>
  onChanged: (callback: (snapshot: KeybindingFileSnapshot) => void) => () => void
}
