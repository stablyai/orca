import { normalizeAgentDefaultSurface } from '../../../../shared/native-chat/settings/native-chat-providers'
import { normalizeUsageLimitAutoContinueDefaultOn } from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import { normalizeNativeChatAppearanceSettings } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { getDefaultVoiceSettings } from '../../../../shared/topo-profiles/constants'
import { normalizePRBotAuthorOverrides } from '../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import { normalizeGiteaApiBaseUrlSetting } from '../../../../shared/source-control/gitea-settings'
import { normalizeNewTabMenuLayout } from '../../../../shared/new-tab-menu/new-tab-menu-layout'
import { normalizeTerminalQuickCommands } from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import {
  parsePredictiveEchoMode,
  parsePredictiveEchoStyle
} from '../../../../shared/terminal/predictive-echo/settings'
import { normalizeOpenInApplications } from '../../../../shared/editor/launch/open-in-applications'

import { normalizeTerminalShortcutPolicy } from '../../../../shared/keybindings/effective'
import { normalizeAppIconId } from '../../../../shared/app-lifecycle/identity/app-icon'
import { normalizeTerminalCustomThemes } from '../../../../shared/terminal-themes/terminal-custom-themes'
import {
  LEGACY_DEFAULT_TERMINAL_THEME_DARK,
  LEGACY_DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../shared/terminal-themes/terminal-theme-defaults'
import { LEGACY_DEFAULT_APP_FONT_FAMILY } from '../../../../shared/app-lifecycle/appearance/app-font-family'
import { normalizePluginOwnedSettings } from '../../../../shared/plugins/capabilities/plugin-owned-settings'
import {
  hasLegacyMatchTerminalSidebar,
  syncLegacyMatchTerminalSidebar
} from '../../../../shared/plugins/appearance/plugin-theme-settings'
import { normalizeTerminalDefaultShell } from '../../../../shared/shell/launch/terminal-default-shell'
import { projectSourceControlAiToLegacyCommitMessageAi } from '../../../../shared/source-control/ai/settings/source-control-ai-legacy-projection'
import { normalizeNativeChatShellEnvironmentVariables } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { normalizeTopoMcpServers } from '../../../../shared/mcp/topo-mcp-server-types'
import { publishedLegacyChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  normalizeLoadedWorkspaceDirSetting,
  stripRetiredGlobalSettings
} from '../../applying-settings/terminal-settings-migrations'
import { readLegacySidekickFlag } from '../../applying-settings/onboarding-normalization'
import { normalizeDefaultTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { normalizeDefaultWorktreeHostId } from '../../../../shared/execution-host/default-worktree-host'
import { normalizeMachineName } from '../../../../shared/remote-runtime/host-metadata/machine-name'
import { normalizeWorkspaceCleanupRules } from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { replaceRetiredSpeechModelId } from '../../../speech/model-catalog'
import type { PersistedState } from '../../../../shared/topo-profiles/persisted-state-types'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import { dictationShortcutModeSettings } from '../../../../shared/speech/dictation/dictation-shortcut-mode'
import type { PreparedLoadedTerminalSettings } from './prepare-loaded-terminal-settings'
import type { PreparedLoadedProfileSettings } from './prepare-loaded-profile-settings'
import { normalizeWslHostsDefaultOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { ONE_SHOT_MIGRATION_MARKERS } from './new-profile-cohort-seeds'
import { isTaskViewPresetId } from '../../../../shared/work-items/task-preset-query'
import { normalizeAllowedUncHosts } from '../../../../shared/file-access/unc-host'
import { normalizePausedAccounts } from '../../../../shared/settings/paused-accounts'
import { normalizeWorkspaceDirHistory } from '../../../../shared/worktree/paths/topo-workspace-layout'

export function normalizeLoadedGlobalSettings(
  parsed: PersistedState,
  terminal: PreparedLoadedTerminalSettings,
  profile: PreparedLoadedProfileSettings
): PersistedState['settings'] {
  const {
    defaults,
    migratedExternalVisibility,
    migratedTerminalScrollback,
    migratedTerminalFontWeight,
    migratedTerminalAttentionNotice,
    migratedTerminalTuiScrollSensitivity,
    migratedSourceControlAi,
    migratedOptionAsAlt,
    migratedFloatingTerminalEnabled,
    migratedOsc52Clipboard,
    migratedTerminalColorOverrides,
    migratedFloatingTerminalCwd,
    migratedFloatingTerminalTrustedCwds
  } = terminal
  const {
    migratedPortugueseUiLanguage,
    migratedExperimentalActivity,
    migratedAutoRenameBranchFromWork,
    migratedPluginSystemEnabled,
    migratedNestedWorkerMaxDepth,
    migratedTerminalCursorStyle,
    migratedTerminalLineHeight,
    terminalRightClickToPasteDefaultedForPlatform,
    taskProviderSettings,
    primarySelectionDefaultedForLinux,
    primarySelectionDefaultedForTerminalDefaults,
    migratePrimarySelectionPlatformDefault,
    stampPrimarySelectionTerminalDefaults,
    migratedDisabledTuiAgents,
    migratedAgentYoloDefaults,
    migratedAgentPermission,
    migratedWindowsRuntimeDefault,
    migratedLocalAccountRuntime,
    loadedCompactWorktreeCards,
    mobilePairingCustomAddress,
    mobilePairingCustomAddresses,
    normalizedNotifications,
    normalizedSourceControlGroupOrder
  } = profile
  const pluginOwnedSettings = normalizePluginOwnedSettings(parsed.settings ?? {})
  const voice = {
    ...getDefaultVoiceSettings(),
    ...parsed.settings?.voice,
    ...migrateDictationShortcutMode(parsed.settings)
  }
  const matchTerminalSidebarInputs = {
    pluginAppThemeLight: pluginOwnedSettings.pluginAppThemeLight,
    pluginAppThemeDark: pluginOwnedSettings.pluginAppThemeDark,
    leftSidebarAppearanceMode: parsed.settings?.leftSidebarAppearanceMode
  }
  const loadedTaskViewPreset: unknown = parsed.settings?.defaultTaskViewPreset

  return {
    ...defaults.settings,
    // Legacy stored booleans cannot distinguish opt-in from the old default; retain explicit true.
    ...normalizeLoadedWorkspaceDirSetting(
      {
        ...stripRetiredGlobalSettings(parsed.settings),
        workspaceDirHistory: normalizeWorkspaceDirHistory(parsed.settings?.workspaceDirHistory)
      },
      defaults.settings
    ),
    defaultTuiAgent: normalizeDefaultTuiAgent(parsed.settings?.defaultTuiAgent),
    defaultWorktreeHostId: normalizeDefaultWorktreeHostId(parsed.settings?.defaultWorktreeHostId),
    agentDefaultSurface: normalizeAgentDefaultSurface(parsed.settings?.agentDefaultSurface),
    nativeChatAppearance: normalizeNativeChatAppearanceSettings(
      parsed.settings?.nativeChatAppearance
    ),
    worktreeVisibilityDefaults: migratedExternalVisibility.defaults,
    workspaceCleanupPolicy: normalizeWorkspaceCleanupRules(parsed.settings?.workspaceCleanupPolicy),
    prBotAuthorOverrides: normalizePRBotAuthorOverrides(parsed.settings?.prBotAuthorOverrides),
    // Only fresh profiles take the on default; a stored profile saved before the key existed was off.
    artifactSharingEnabled: parsed.settings?.artifactSharingEnabled === true,
    // Carry the retired sidekick flag into pet settings.
    experimentalPet: parsed.settings?.experimentalPet ?? readLegacySidekickFlag(parsed) ?? false,
    // Migrate old platform defaults once; retain later opt-outs.
    primarySelectionMiddleClickPaste: migratePrimarySelectionPlatformDefault
      ? true
      : (parsed.settings?.primarySelectionMiddleClickPaste ??
        defaults.settings.primarySelectionMiddleClickPaste),
    primarySelectionMiddleClickPasteDefaultedForLinux:
      primarySelectionDefaultedForLinux ||
      (process.platform === 'linux' && migratePrimarySelectionPlatformDefault),
    primarySelectionMiddleClickPasteDefaultedForTerminalDefaults:
      primarySelectionDefaultedForTerminalDefaults || stampPrimarySelectionTerminalDefaults,
    ...migratedAutoRenameBranchFromWork,
    ...migratedPluginSystemEnabled,
    ...normalizeWslHostsDefaultOn(parsed.settings),
    ...normalizeUsageLimitAutoContinueDefaultOn(parsed.settings),
    ...migratedNestedWorkerMaxDepth,
    ...migratedTerminalCursorStyle,
    terminalLineHeight: migratedTerminalLineHeight,
    ...migratedTerminalFontWeight,
    ...migratedTerminalAttentionNotice,
    // False was always explicit; the old true default may be reset once.
    terminalRightClickToPaste: terminalRightClickToPasteDefaultedForPlatform
      ? (parsed.settings?.terminalRightClickToPaste ?? defaults.settings.terminalRightClickToPaste)
      : parsed.settings?.terminalRightClickToPaste === false
        ? false
        : defaults.settings.terminalRightClickToPaste,
    terminalRightClickToPasteDefaultedForPlatform: true,
    terminalRemotePredictiveEcho: parsePredictiveEchoMode(
      parsed.settings?.terminalRemotePredictiveEcho
    ),
    terminalRemotePredictiveEchoStyle: parsePredictiveEchoStyle(
      parsed.settings?.terminalRemotePredictiveEchoStyle
    ),
    ...migratedTerminalTuiScrollSensitivity.settings,
    experimentalActivity: migratedExperimentalActivity,
    experimentalActivityDefaultedOffForAllUsers: true,
    agentsSidebarMigratedFromExperimental:
      parsed.settings?.agentsSidebarMigratedFromExperimental === true ||
      migratedExperimentalActivity,
    experimentalAgentDashboardEverEnabled:
      parsed.settings?.experimentalAgentDashboardEverEnabled === true ||
      parsed.settings?.experimentalAgentDashboardPopout === true ||
      // Only 'popout' proves a choice: v1.4.156-v1.4.175 saved 'in-window' as the default.
      parsed.settings?.experimentalAgentDashboardMode === 'popout',
    compactWorktreeCards: loadedCompactWorktreeCards,
    experimentalCompactWorktreeCards: undefined,
    terminalMacOptionAsAlt: migratedOptionAsAlt,
    ...migrateReskinDefaults(parsed.settings, defaults.settings),
    reskinDefaultsMigrated: true,
    ...ONE_SHOT_MIGRATION_MARKERS.settings,
    localWindowsRuntimeDefault: migratedWindowsRuntimeDefault,
    localAccountRuntime: migratedLocalAccountRuntime,
    localAccountRuntimeDefaultedToAutoForAllUsers: true,
    ...migratedOsc52Clipboard,
    ...migratedTerminalColorOverrides,
    floatingTerminalEnabled: migratedFloatingTerminalEnabled,
    floatingTerminalDefaultedForAllUsers: true,
    floatingTerminalCwd: migratedFloatingTerminalCwd,
    floatingTerminalTrustedCwds: migratedFloatingTerminalTrustedCwds,
    floatingTerminalCwdMigratedToAppWorkspace: true,
    terminalScrollbackRows: migratedTerminalScrollback.rows,
    terminalDefaultShell: normalizeTerminalDefaultShell(parsed.settings?.terminalDefaultShell),
    terminalQuickCommands: normalizeTerminalQuickCommands(parsed.settings?.terminalQuickCommands),
    newTabMenuLayout: normalizeNewTabMenuLayout(parsed.settings?.newTabMenuLayout),
    floatingTerminalNewTabMenuLayout: normalizeNewTabMenuLayout(
      parsed.settings?.floatingTerminalNewTabMenuLayout
    ),
    terminalCustomThemes: normalizeTerminalCustomThemes(parsed.settings?.terminalCustomThemes),
    ...pluginOwnedSettings,
    ...syncLegacyMatchTerminalSidebar(
      matchTerminalSidebarInputs,
      hasLegacyMatchTerminalSidebar(matchTerminalSidebarInputs)
    ),
    appIcon: normalizeAppIconId(parsed.settings?.appIcon),
    mobilePairingCustomAddress,
    mobilePairingCustomAddresses,
    machineName: normalizeMachineName(parsed.settings?.machineName),
    minimizeToTrayOnClose: parsed.settings?.minimizeToTrayOnClose === true,
    // Default-on values round-trip off-platform; macOS consumers gate the actual effect.
    showMenuBarIcon: parsed.settings?.showMenuBarIcon !== false,
    linuxTilingWindowMode: parsed.settings?.linuxTilingWindowMode === true,
    ...migratedPortugueseUiLanguage,
    nativeChatInheritShellEnvironment: parsed.settings?.nativeChatInheritShellEnvironment !== false,
    nativeChatShellEnvironmentVariables: normalizeNativeChatShellEnvironmentVariables(
      parsed.settings?.nativeChatShellEnvironmentVariables
    ),
    topoMcpServers: normalizeTopoMcpServers(parsed.settings?.topoMcpServers),
    // Old clients identify hosts with per-chat permissions through this valid value.
    nativeChatPermissionMode: publishedLegacyChatPermissionMode({
      ...parsed.settings,
      ...migratedAgentYoloDefaults,
      ...migratedAgentPermission
    }),
    defaultTaskSource: taskProviderSettings.defaultTaskSource,
    defaultTaskViewPreset: isTaskViewPresetId(loadedTaskViewPreset)
      ? loadedTaskViewPreset
      : defaults.settings.defaultTaskViewPreset,
    visibleTaskProviders: taskProviderSettings.visibleTaskProviders,
    visibleTaskProvidersDefaultedForJira: true,
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      parsed.settings?.terminalShortcutPolicy
    ),
    disabledTuiAgents: migratedDisabledTuiAgents,
    ...migratedAgentYoloDefaults,
    ...migratedAgentPermission,
    claudeAgentTeamsDefaultDisabledMigrated: true,
    sshRemoteCliControlExistingHostsMigrated: true,
    agentWorkspaceTrustExistingReposMigrated: true,
    openInApplications: normalizeOpenInApplications(parsed.settings?.openInApplications, {
      seedDefaults: true
    }),
    allowedUncHosts: normalizeAllowedUncHosts(parsed.settings?.allowedUncHosts),
    pausedAccounts: normalizePausedAccounts(parsed.settings?.pausedAccounts, {
      claude: parsed.settings?.claudeManagedAccounts,
      codex: parsed.settings?.codexManagedAccounts
    }),
    notifications: normalizedNotifications,
    sourceControlAi: migratedSourceControlAi,
    sourceControlGroupOrder: normalizedSourceControlGroupOrder,
    giteaApiBaseUrl: normalizeGiteaApiBaseUrlSetting(parsed.settings?.giteaApiBaseUrl),
    // Refresh the legacy projection for rollback builds that still read commitMessageAi.
    commitMessageAi: projectSourceControlAiToLegacyCommitMessageAi(
      migratedSourceControlAi,
      parsed.settings?.commitMessageAi ?? defaults.settings.commitMessageAi
    ),
    voice: { ...voice, sttModel: replaceRetiredSpeechModelId(voice.sttModel) },
    voiceDictationModeDefaultedToAuto: true
  }
}

function migrateDictationShortcutMode(
  settings: PersistedState['settings'] | undefined
): Pick<VoiceSettings, 'dictationMode' | 'dictationHoldToRecord'> {
  const stored: { dictationMode?: unknown; dictationHoldToRecord?: unknown } = settings?.voice ?? {}
  if (stored.dictationMode === 'hold') {
    return dictationShortcutModeSettings('hold')
  }
  // Builds from 3d2b0b12812 stored Auto as 'auto'. A 'toggle' saved before the marker was everyone's old default.
  const dictationHoldToRecord =
    stored.dictationMode === 'auto' ||
    (typeof stored.dictationHoldToRecord === 'boolean'
      ? stored.dictationHoldToRecord
      : settings?.voiceDictationModeDefaultedToAuto !== true)
  return dictationShortcutModeSettings(dictationHoldToRecord ? 'auto' : 'toggle')
}

/** Moves values still equal to a pre-reskin default to the current default, once per profile. */
function migrateReskinDefaults(
  saved: PersistedState['settings'] | undefined,
  defaults: PersistedState['settings']
): Partial<PersistedState['settings']> {
  if (!saved || saved.reskinDefaultsMigrated === true) {
    return {}
  }
  return {
    ...(saved.appFontFamily === LEGACY_DEFAULT_APP_FONT_FAMILY && {
      appFontFamily: defaults.appFontFamily
    }),
    ...(saved.terminalThemeDark === LEGACY_DEFAULT_TERMINAL_THEME_DARK && {
      terminalThemeDark: defaults.terminalThemeDark
    }),
    ...(saved.terminalThemeLight === LEGACY_DEFAULT_TERMINAL_THEME_LIGHT && {
      terminalThemeLight: defaults.terminalThemeLight
    })
  }
}
