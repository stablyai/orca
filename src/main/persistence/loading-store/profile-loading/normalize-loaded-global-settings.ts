import { normalizeSwitchingByProvider } from '#shared/settings/automatic-account-switching'
import { normalizeAgentDefaultSurface } from '../../../../shared/native-chat/settings/native-chat-providers'
import { normalizeUsageLimitAutoContinueDefaultOn } from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import { normalizeNativeChatAppearanceSettings } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { getDefaultVoiceSettings } from '../../../../shared/orca-profiles/constants'
import { DEFAULT_UNLOAD_MODEL_AFTER_MINUTES } from '#shared/speech/models/voice-model-unload'
import { normalizePRBotAuthorOverrides } from '../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import { normalizeGiteaApiBaseUrlSetting } from '../../../../shared/source-control/gitea-settings'
import { normalizeNewTabMenuLayout } from '../../../../shared/new-tab-menu/new-tab-menu-layout'
import { loadTerminalQuickCommands } from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import {
  parsePredictiveEchoMode,
  parsePredictiveEchoStyle
} from '../../../../shared/terminal/predictive-echo/settings'
import { normalizeOpenInApplications } from '../../../../shared/editor/launch/open-in-applications'

import { normalizeTerminalShortcutPolicy } from '../../../../shared/keybindings/effective'
import { normalizeAppIconId } from '../../../../shared/app-lifecycle/identity/app-icon'
import { normalizeTerminalCustomThemes } from '../../../../shared/terminal-themes/terminal-custom-themes'
import { normalizePluginOwnedSettings } from '../../../../shared/plugins/capabilities/plugin-owned-settings'
import {
  hasLegacyMatchTerminalSidebar,
  syncLegacyMatchTerminalSidebar
} from '../../../../shared/plugins/appearance/plugin-theme-settings'
import { normalizeTerminalDefaultShell } from '../../../../shared/shell/launch/terminal-default-shell'
import { projectSourceControlAiToLegacyCommitMessageAi } from '../../../../shared/source-control/ai/settings/source-control-ai-legacy-projection'
import { getDefaultCommitMessageAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import { normalizeNativeChatShellEnvironmentVariables } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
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
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import { dictationShortcutModeSettings } from '../../../../shared/speech/dictation/dictation-shortcut-mode'
import type { PreparedLoadedTerminalSettings } from './prepare-loaded-terminal-settings'
import type { PreparedLoadedProfileSettings } from './prepare-loaded-profile-settings'
import { normalizeWslHostsDefaultOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { ONE_SHOT_MIGRATION_MARKERS } from './new-profile-cohort-seeds'
import { isTaskViewPresetId } from '../../../../shared/work-items/task-preset-query'
import { normalizeAllowedUncHosts } from '../../../../shared/file-access/unc-host'
import { normalizePausedAccounts } from '../../../../shared/settings/paused-accounts'
import { normalizeCustomAcpAgents } from '#shared/acp/custom-acp-agents'
import { normalizeCustomCliAgents } from '#shared/agent-launch/custom-cli-agents'
import { normalizeGitHubProjectSettings } from '#shared/github/projects/project-view-order'
import { normalizeWorkspaceDirHistory } from '../../../../shared/worktree/paths/orca-workspace-layout'
import {
  hasDamagedPreNormalizedSettings,
  sanitizeLoadedGlobalSettings
} from '#shared/desktop-settings/desktop-settings-update-schema'
import {
  isActualPlainObject,
  salvageLoadedAccountList,
  salvageLoadedClaudeManagedAccount,
  salvageLoadedCodexManagedAccount,
  salvageLoadedVoiceSettings,
  sanitizeStringRecord
} from '#shared/settings/desktop-settings-value-checks'

export function normalizeLoadedGlobalSettings(
  parsed: PersistedState,
  terminal: PreparedLoadedTerminalSettings,
  profile: PreparedLoadedProfileSettings,
  markNeedsSave?: () => void
): PersistedState['settings'] {
  const {
    defaults,
    migratedExternalVisibility,
    migratedTerminalScrollback,
    migratedTerminalFontWeight,
    migratedTerminalTuiScrollSensitivity,
    migratedSourceControlAi,
    salvagedLegacyCommitMessageAi,
    migratedOptionAsAlt,
    migratedFloatingTerminalEnabled,
    migratedOsc52Clipboard,
    migratedTerminalColorOverrides,
    migratedFloatingTerminalCwd,
    migratedFloatingTerminalTrustedCwds
  } = terminal
  const {
    migratedPortugueseUiLanguage,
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
  const strippedSettings = stripRetiredGlobalSettings(parsed.settings)
  const salvaged = salvageLoadedSettingsCollections(
    parsed.settings,
    strippedSettings,
    markNeedsSave
  )
  const matchTerminalSidebarInputs = {
    pluginAppThemeLight: pluginOwnedSettings.pluginAppThemeLight,
    pluginAppThemeDark: pluginOwnedSettings.pluginAppThemeDark,
    leftSidebarAppearanceMode: parsed.settings?.leftSidebarAppearanceMode
  }
  const loadedTaskViewPreset: unknown = parsed.settings?.defaultTaskViewPreset

  const assembled: PersistedState['settings'] = {
    ...defaults.settings,
    // Legacy stored booleans cannot distinguish opt-in from the old default; retain explicit true.
    ...normalizeLoadedWorkspaceDirSetting(
      {
        ...strippedSettings,
        workspaceDirHistory: normalizeWorkspaceDirHistory(parsed.settings?.workspaceDirHistory)
      },
      defaults.settings
    ),
    agentCmdOverrides: salvaged.agentCmdOverrides,
    claudeManagedAccounts: salvaged.claudeManagedAccounts,
    codexManagedAccounts: salvaged.codexManagedAccounts,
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
    experimentalAgentDashboardEverEnabled:
      parsed.settings?.experimentalAgentDashboardEverEnabled === true ||
      parsed.settings?.experimentalAgentDashboardPopout === true ||
      // Only 'popout' proves a choice: v1.4.156-v1.4.175 saved 'in-window' as the default.
      parsed.settings?.experimentalAgentDashboardMode === 'popout',
    compactWorktreeCards: loadedCompactWorktreeCards,
    experimentalCompactWorktreeCards: undefined,
    terminalMacOptionAsAlt: migratedOptionAsAlt,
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
    ...loadTerminalQuickCommands(parsed.settings ?? {}),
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
    githubProjects: parsed.settings?.githubProjects
      ? normalizeGitHubProjectSettings(parsed.settings.githubProjects)
      : defaults.settings.githubProjects,
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      parsed.settings?.terminalShortcutPolicy
    ),
    disabledTuiAgents: migratedDisabledTuiAgents,
    customAcpAgents: normalizeCustomAcpAgents(parsed.settings?.customAcpAgents),
    customCliAgents: normalizeCustomCliAgents(parsed.settings?.customCliAgents),
    ...migratedAgentYoloDefaults,
    ...migratedAgentPermission,
    claudeAgentTeamsDefaultDisabledMigrated: true,
    sshRemoteCliControlExistingHostsMigrated: true,
    agentWorkspaceTrustExistingReposMigrated: true,
    openInApplications: normalizeOpenInApplications(parsed.settings?.openInApplications, {
      seedDefaults: true
    }),
    allowedUncHosts: normalizeAllowedUncHosts(parsed.settings?.allowedUncHosts),
    automaticAccountSwitchingByProvider: normalizeSwitchingByProvider(
      parsed.settings?.automaticAccountSwitchingByProvider
    ),
    pausedAccounts: normalizePausedAccounts(parsed.settings?.pausedAccounts, {
      claude: salvaged.claudeManagedAccounts,
      codex: salvaged.codexManagedAccounts
    }),
    notifications: normalizedNotifications,
    sourceControlAi: migratedSourceControlAi,
    sourceControlGroupOrder: normalizedSourceControlGroupOrder,
    giteaApiBaseUrl: normalizeGiteaApiBaseUrlSetting(parsed.settings?.giteaApiBaseUrl),
    // Refresh the legacy projection for rollback builds that still read commitMessageAi.
    commitMessageAi: projectSourceControlAiToLegacyCommitMessageAi(
      migratedSourceControlAi,
      salvagedLegacyCommitMessageAi
        ? {
            ...(defaults.settings.commitMessageAi ?? getDefaultCommitMessageAiSettings()),
            ...salvagedLegacyCommitMessageAi
          }
        : defaults.settings.commitMessageAi
    ),
    voice: {
      ...salvaged.voice,
      sttModel: replaceRetiredSpeechModelId(salvaged.voice.sttModel),
      // Settings save in full, so a 15 from before the marker is almost always the old default.
      ...(parsed.settings?.voiceModelUnloadDefaultedToFive !== true &&
      salvaged.voice.unloadModelAfterMinutes === 15
        ? { unloadModelAfterMinutes: DEFAULT_UNLOAD_MODEL_AFTER_MINUTES }
        : {})
    },
    voiceDictationModeDefaultedToAuto: true,
    voiceModelUnloadDefaultedToFive: true
  }
  const sanitized = sanitizeLoadedGlobalSettings(assembled, defaults.settings)
  if (sanitized.repaired || hasDamagedPreNormalizedSettings(parsed.settings)) {
    markNeedsSave?.()
  }
  return sanitized.settings
}

function salvageLoadedSettingsCollections(
  settings: PersistedState['settings'] | undefined,
  strippedSettings: Partial<PersistedState['settings']>,
  markNeedsSave?: () => void
) {
  const rawAgentCmdOverrides: unknown = strippedSettings.agentCmdOverrides
  const agentCmdOverrides = sanitizeStringRecord(rawAgentCmdOverrides)
  const overridesRepaired =
    rawAgentCmdOverrides !== undefined &&
    (!isActualPlainObject(rawAgentCmdOverrides) ||
      Object.keys(agentCmdOverrides).length !== Object.keys(rawAgentCmdOverrides).length)
  const voice = salvageLoadedVoiceSettings(
    settings?.voice,
    getDefaultVoiceSettings(),
    migrateDictationShortcutMode(settings)
  )
  const claude = salvageLoadedAccountList(
    settings?.claudeManagedAccounts,
    salvageLoadedClaudeManagedAccount
  )
  const codex = salvageLoadedAccountList(
    settings?.codexManagedAccounts,
    salvageLoadedCodexManagedAccount
  )
  if (overridesRepaired || voice.repaired || claude.repaired || codex.repaired) {
    markNeedsSave?.()
  }
  return {
    agentCmdOverrides,
    voice: voice.voice,
    claudeManagedAccounts: claude.accounts,
    codexManagedAccounts: codex.accounts
  }
}

function migrateDictationShortcutMode(
  settings: PersistedState['settings'] | undefined
): Pick<VoiceSettings, 'dictationMode' | 'dictationHoldToRecord'> {
  const stored: { dictationMode?: unknown; dictationHoldToRecord?: unknown } = isActualPlainObject(
    settings?.voice
  )
    ? settings.voice
    : {}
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
