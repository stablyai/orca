import { homedir } from 'node:os'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { OrcaWorkspaceLayout } from '../../../shared/worktree/paths/orca-workspace-layout'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseAgentCommand } from '../../../shared/agent-launch/startup/agent-command-plan'
import {
  legacyTerminalScrollbackBytesToRows,
  normalizeDesktopTerminalScrollbackRows
} from '../../../shared/terminal/replay/terminal-scrollback-policy'
import {
  DEFAULT_TUI_AGENT_ARGS,
  DEFAULT_TUI_AGENT_ENV,
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { normalizeWorkspaceDirInput } from '../../../shared/worktree/paths/workspace-dir-input'

/** A raw ~ or padded absolute path resolves inside each repo (#34944, STA-14308); normalize at the store boundary. */
export function normalizeWorkspaceDirSetting(
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const normalized = { ...settings }
  if ('workspaceDir' in settings) {
    if (typeof settings.workspaceDir === 'string' && settings.workspaceDir.trim()) {
      normalized.workspaceDir = expandLeadingHomePath(
        normalizeWorkspaceDirInput(settings.workspaceDir, process.platform === 'win32'),
        homedir()
      )
    } else {
      delete normalized.workspaceDir
    }
  }
  if ('workspaceDirHistory' in settings) {
    const entries = Array.isArray(settings.workspaceDirHistory) ? settings.workspaceDirHistory : []
    normalized.workspaceDirHistory = entries.filter(
      (layout) =>
        typeof layout?.path === 'string' &&
        layout.path.trim().length > 0 &&
        typeof layout.nestWorkspaces === 'boolean'
    )
  }
  return normalized
}

/** Keep a repaired saved spelling in history so checkouts under its old root keep their visibility. */
export function normalizeLoadedWorkspaceDirSetting(
  settings: Partial<GlobalSettings>,
  defaults: GlobalSettings
): Partial<GlobalSettings> {
  const normalized = normalizeWorkspaceDirSetting(settings)
  if (normalized.workspaceDir === undefined || normalized.workspaceDir === settings.workspaceDir) {
    return normalized
  }
  const history = buildWorkspaceDirHistoryForUpdate(
    { ...defaults, ...normalized, workspaceDir: settings.workspaceDir ?? defaults.workspaceDir },
    { workspaceDir: normalized.workspaceDir }
  )
  return history ? { ...normalized, workspaceDirHistory: history } : normalized
}

export function buildWorkspaceDirHistoryForUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): OrcaWorkspaceLayout[] | null {
  if (!('workspaceDir' in updates) && !('nestWorkspaces' in updates)) {
    return null
  }
  const nextPath = updates.workspaceDir ?? current.workspaceDir
  const nextNestWorkspaces = updates.nestWorkspaces ?? current.nestWorkspaces
  if (
    normalizeRuntimePathForComparison(nextPath) ===
      normalizeRuntimePathForComparison(current.workspaceDir) &&
    nextNestWorkspaces === current.nestWorkspaces
  ) {
    return null
  }

  const previousLayout = {
    path: current.workspaceDir,
    nestWorkspaces: current.nestWorkspaces
  }
  const existing = current.workspaceDirHistory ?? []
  const next = [...existing]
  const previousKey = getWorkspaceLayoutHistoryKey(previousLayout)
  if (!next.some((layout) => getWorkspaceLayoutHistoryKey(layout) === previousKey)) {
    next.push(previousLayout)
  }
  return next
}

export type LegacyTerminalScrollbackSettings = {
  terminalScrollbackRows?: unknown
  terminalScrollbackBytes?: unknown
}

export const LEGACY_TERMINAL_TUI_SCROLL_SENSITIVITY_DEFAULT = 3

export function readLegacyTerminalScrollbackSettings(
  settings: unknown
): LegacyTerminalScrollbackSettings {
  return settings && typeof settings === 'object'
    ? (settings as LegacyTerminalScrollbackSettings)
    : {}
}

type RetiredGlobalSettings = {
  agentNativeChatPermissionModes?: unknown
  setupScriptLaunchMode?: unknown
  terminalScrollbackBytes?: unknown
  enableGitHubAttribution?: unknown
  showAgentsSidebar?: unknown
  // Older builds interpret an absent managed-server switch as off.
  experimentalManagedServers?: unknown
  // Remove legacy settings secrets now owned by the main-process credential store.
  opencodeGoApiKey?: unknown
  experimentalStructuredNativeChat?: unknown
  openAgentTabsInChatByDefault?: unknown
  // Chat UI left Experimental; the per-agent Chat | CLI choice decides what opens.
  experimentalNativeChat?: unknown
  orchestrationHeartbeatsEnabled?: unknown
  orchestrationHeartbeatIntervalMinutes?: unknown
  // Full-access plugins now need only their own approval.
  pluginFullAccessEnabled?: unknown
  // Extensions left Experimental and default on; browserExtensionsEnabled replaces this.
  experimentalBrowserExtensions?: unknown
  // Orca no longer keeps its own agy, so its kill switch has nothing to turn off.
  antigravityManagedAgyEnabled?: unknown
  // Antigravity usage is enabled by default via the standard status-bar toggle again.
  antigravityUsageEnabled?: unknown
  // Account order and auto-switching left Experimental; automaticAccountSwitching stays user-opted-in.
  experimentalAccountSwitching?: unknown
  // Skip on the first-bot card now turns Enable bots off; the old flag hid bots with that switch still on.
  botsOnboardingCardHidden?: unknown
}

// Orca's own agy and its retired ACP server lived here; users install agy themselves now.
const RETIRED_AGY_COPY = /[\\/]agent-runtimes[\\/](?:agy|antigravity)[\\/]/i

/** Whether the program `command` runs (never an argument) is in Orca's retired agy folders. */
function runsRetiredAgyCopy(command: string): boolean {
  // PowerShell needs `&` before a quoted path; the path after it is the program.
  const input = command.trim().replace(/^&\s*/, '')
  const windowsPath = /^["']?(?:[A-Za-z]:[\\/]|\\\\)/.test(input)
  const parsed = parseAgentCommand('', input, windowsPath ? 'literal' : 'escape')
  return parsed.ok && RETIRED_AGY_COPY.test(parsed.binary)
}

/** An Antigravity Command naming Orca's deleted copy would leave terminals launching nothing. */
function withoutRetiredAgyCommand(
  overrides: GlobalSettings['agentCmdOverrides'] | undefined
): GlobalSettings['agentCmdOverrides'] | undefined {
  const command = overrides?.antigravity
  if (typeof command !== 'string' || !runsRetiredAgyCopy(command)) {
    return overrides
  }
  const { antigravity: _retiredCopy, ...rest } = overrides ?? {}
  void _retiredCopy
  return rest
}

export function stripRetiredGlobalSettings(
  settings: Partial<GlobalSettings> | undefined
): Partial<GlobalSettings> {
  const {
    agentNativeChatPermissionModes: _retiredChatPermissionCopies,
    setupScriptLaunchMode: _legacySetupScriptLaunchMode,
    terminalScrollbackBytes: _legacyScrollbackBytes,
    enableGitHubAttribution: _legacyGitHubAttribution,
    showAgentsSidebar: _legacyShowAgentsSidebar,
    experimentalManagedServers: _retiredManagedServersExperiment,
    opencodeGoApiKey: _legacyOpenCodeGoApiKey,
    experimentalStructuredNativeChat: _legacyStructuredNativeChat,
    openAgentTabsInChatByDefault: _legacyChatDefaultView,
    experimentalNativeChat: _retiredChatUiExperiment,
    orchestrationHeartbeatsEnabled: _retiredHeartbeatsEnabled,
    orchestrationHeartbeatIntervalMinutes: _retiredHeartbeatInterval,
    pluginFullAccessEnabled: _retiredPluginFullAccessSwitch,
    experimentalBrowserExtensions: _retiredBrowserExtensionsExperiment,
    antigravityManagedAgyEnabled: _retiredManagedAgySwitch,
    antigravityUsageEnabled: _retiredAntigravityUsageOptIn,
    experimentalAccountSwitching: retiredAccountSwitchingExperiment,
    botsOnboardingCardHidden: _retiredBotsOnboardingCardHidden,
    ...rest
  } = (settings ?? {}) as Partial<GlobalSettings> & RetiredGlobalSettings
  void _retiredChatPermissionCopies
  void _legacySetupScriptLaunchMode
  void _legacyScrollbackBytes
  void _legacyGitHubAttribution
  void _legacyShowAgentsSidebar
  void _retiredManagedServersExperiment
  void _legacyOpenCodeGoApiKey
  void _legacyStructuredNativeChat
  void _legacyChatDefaultView
  void _retiredChatUiExperiment
  void _retiredHeartbeatsEnabled
  void _retiredHeartbeatInterval
  void _retiredPluginFullAccessSwitch
  void _retiredBrowserExtensionsExperiment
  void _retiredManagedAgySwitch
  void _retiredAntigravityUsageOptIn
  void _retiredBotsOnboardingCardHidden
  // Keep auto-switching off for profiles where the retired experiment had been turned back off,
  // and migrate legacy { acceptedAt } / null records to booleans.
  if (
    settings &&
    'experimentalAccountSwitching' in settings &&
    retiredAccountSwitchingExperiment !== true
  ) {
    delete rest.automaticAccountSwitching
  } else if ('automaticAccountSwitching' in rest) {
    const raw: unknown = rest.automaticAccountSwitching
    if (typeof raw === 'boolean') {
      rest.automaticAccountSwitching = raw
    } else if (
      raw &&
      typeof raw === 'object' &&
      'acceptedAt' in raw &&
      typeof raw.acceptedAt === 'number' &&
      Number.isSafeInteger(raw.acceptedAt) &&
      raw.acceptedAt > 0
    ) {
      rest.automaticAccountSwitching = true
    } else {
      delete rest.automaticAccountSwitching
    }
  }
  const agentCmdOverrides = withoutRetiredAgyCommand(rest.agentCmdOverrides)
  return agentCmdOverrides === rest.agentCmdOverrides ? rest : { ...rest, agentCmdOverrides }
}

/** A profile saved before the default-view switch retired, with Chat UI on and new tabs opening in the terminal. */
export function savedChatUiWithTerminalDefaultView(settings: unknown): boolean {
  return (
    typeof settings === 'object' &&
    settings !== null &&
    'experimentalNativeChat' in settings &&
    settings.experimentalNativeChat === true &&
    'openAgentTabsInChatByDefault' in settings &&
    settings.openAgentTabsInChatByDefault !== true
  )
}

export function migrateTerminalScrollbackRows(settings: unknown): {
  rows: number
  needsSave: boolean
} {
  const legacySettings = readLegacyTerminalScrollbackSettings(settings)
  const hasRows = Object.hasOwn(legacySettings, 'terminalScrollbackRows')
  const hasLegacyBytes = Object.hasOwn(legacySettings, 'terminalScrollbackBytes')
  const rows = hasRows
    ? normalizeDesktopTerminalScrollbackRows(legacySettings.terminalScrollbackRows)
    : legacyTerminalScrollbackBytesToRows(legacySettings.terminalScrollbackBytes)

  return {
    rows,
    needsSave: !hasRows || hasLegacyBytes || legacySettings.terminalScrollbackRows !== rows
  }
}

export function migrateTerminalTuiScrollSensitivityDefault(settings: GlobalSettings | undefined): {
  settings: Pick<
    GlobalSettings,
    'terminalTuiScrollSensitivity' | 'terminalTuiScrollSensitivityDefaultedToOne'
  >
  needsSave: boolean
} {
  const alreadyDefaultedToOne = settings?.terminalTuiScrollSensitivityDefaultedToOne === true
  const current = settings?.terminalTuiScrollSensitivity
  const shouldMoveInheritedDefault =
    !alreadyDefaultedToOne &&
    (current === undefined || current === LEGACY_TERMINAL_TUI_SCROLL_SENSITIVITY_DEFAULT)
  const terminalTuiScrollSensitivity = shouldMoveInheritedDefault ? 1 : (current ?? 1)

  return {
    settings: {
      terminalTuiScrollSensitivity,
      terminalTuiScrollSensitivityDefaultedToOne: true
    },
    needsSave: !alreadyDefaultedToOne || current === undefined
  }
}

export function getWorkspaceLayoutHistoryKey(layout: OrcaWorkspaceLayout): string {
  return `${normalizeRuntimePathForComparison(layout.path)}:${layout.nestWorkspaces}`
}

export function migrateAgentYoloDefaults(
  settings: GlobalSettings | undefined
): Pick<GlobalSettings, 'agentDefaultArgs' | 'agentDefaultEnv' | 'agentYoloDefaultsMigrated'> {
  const existingArgs = normalizeTuiAgentArgsRecord(settings?.agentDefaultArgs)
  const existingEnv = normalizeTuiAgentEnvRecord(settings?.agentDefaultEnv)
  if (existingArgs.devin === '--permission-mode bypass') {
    existingArgs.devin = DEFAULT_TUI_AGENT_ARGS.devin
  }
  if (settings?.agentYoloDefaultsMigrated === true) {
    // Pin newly added agents to manual; missing keys otherwise inherit current yolo defaults.
    for (const agent of Object.keys(DEFAULT_TUI_AGENT_ARGS)) {
      if (!(agent in existingArgs)) {
        existingArgs[agent as keyof typeof DEFAULT_TUI_AGENT_ARGS] = ''
      }
    }
    for (const agent of Object.keys(DEFAULT_TUI_AGENT_ENV)) {
      if (!(agent in existingEnv)) {
        existingEnv[agent as keyof typeof DEFAULT_TUI_AGENT_ENV] = {}
      }
    }
    return {
      agentDefaultArgs: existingArgs,
      agentDefaultEnv: existingEnv,
      agentYoloDefaultsMigrated: true
    }
  }

  const commandOverrides = settings?.agentCmdOverrides ?? {}
  const migratedArgs = { ...existingArgs }
  for (const [agent, args] of Object.entries(DEFAULT_TUI_AGENT_ARGS)) {
    if (agent in migratedArgs) {
      continue
    }
    if (agent in commandOverrides) {
      migratedArgs[agent as keyof typeof DEFAULT_TUI_AGENT_ARGS] = ''
      continue
    }
    migratedArgs[agent as keyof typeof DEFAULT_TUI_AGENT_ARGS] = args
  }

  const migratedEnv = { ...existingEnv }
  for (const [agent, env] of Object.entries(DEFAULT_TUI_AGENT_ENV)) {
    if (agent in migratedEnv) {
      continue
    }
    if (agent in commandOverrides) {
      migratedEnv[agent as keyof typeof DEFAULT_TUI_AGENT_ENV] = {}
      continue
    }
    migratedEnv[agent as keyof typeof DEFAULT_TUI_AGENT_ENV] = { ...env }
  }

  return {
    // Legacy command overrides establish user ownership of launch defaults.
    agentDefaultArgs: migratedArgs,
    agentDefaultEnv: migratedEnv,
    agentYoloDefaultsMigrated: true
  }
}
