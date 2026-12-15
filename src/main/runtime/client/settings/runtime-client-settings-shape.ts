// What a paired client reads and may write of this host's settings.

import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type {
  HostOwnedSettings,
  ReportedHostOwnedSettings
} from '../../../../shared/settings/host-owned-settings'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import {
  normalizeGlobalWindowsRuntimeDefault,
  type GlobalWindowsRuntimeDefault
} from '../../../../shared/execution-host/project-runtime-preference'
import { hostNativeChatDefaults } from '../../../../shared/native-chat/settings/native-chat-providers'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  mergeWorkspaceCleanupRulesInput,
  type WorkspaceCleanupRules,
  type WorkspaceCleanupRulesInput
} from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { legacyLaunchTextUpdates } from '../../../../shared/agent-launch/choices/agent-launch-permission-updates'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type {
  HostNotificationSettings,
  NotificationSettings
} from '../../../../shared/notifications/notification-settings-types'
import type { SourceControlAiActionDefaults } from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { TASK_PROVIDERS } from '../../../../shared/work-items/task-providers'
import type { NativeChatDefaultSettings } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'

type RuntimeTaskSourceSettings = Pick<
  GlobalSettings,
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'visibleTaskProviders'
  | 'jiraIntegrationVisible'
  | 'linearIntegrationVisible'
>

export function projectRuntimeTaskSourceSettings(
  settings: Partial<RuntimeTaskSourceSettings>
): RuntimeTaskSourceSettings {
  return {
    defaultTaskSource: settings.defaultTaskSource ?? 'github',
    defaultTaskViewPreset: settings.defaultTaskViewPreset ?? 'issues',
    visibleTaskProviders: settings.visibleTaskProviders ?? [...TASK_PROVIDERS],
    jiraIntegrationVisible: settings.jiraIntegrationVisible,
    linearIntegrationVisible: settings.linearIntegrationVisible
  }
}

export type RuntimeClientSettings = Pick<
  GlobalSettings,
  | 'defaultTuiAgent'
  | 'defaultWorktreeHostId'
  | 'newWorkspaceSetupOnly'
  | 'disabledTuiAgents'
  | 'agentCmdOverrides'
  | 'agentDefaultArgs'
  | 'agentDefaultEnv'
  | 'agentStatusHooksEnabled'
  | 'claudeSubagentNavigationEnabled'
  | 'terminalCopyTrimsGutter'
  | 'terminalScrollOnUserInput'
  | 'terminalScrollbackRows'
  | 'terminalWordSeparator'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'worktreeCardStyleInSettings'
  | 'worktreeCardDetailsRow'
  | 'compactWorktreeCards'
  | 'showPinnedWorktreesInGroups'
  | 'minimaxGroupId'
  | 'minimaxUsageModels'
  | 'minimaxEndpoint'
  | 'zcodePlanSite'
  | 'prBotAuthorOverrides'
  | 'worktreeVisibilityDefaults'
  | 'machineName'
  | 'nativeChatPermissionMode'
  | 'botFollowUps'
  | 'nativeChatQueueFollowUps'
  | 'nativeChatCiResultLines'
  | 'sourceControlGroupOrder'
  | 'sourceControlCompareAgainstUpstream'
  | 'prAutoRefresh'
  | 'diffShowWhitespace'
  | 'newTabMenuLayout'
  | 'floatingTerminalNewTabMenuLayout'
> & {
  /** Present on hosts that accept paired edits to their artifact publishing setting. */
  artifactSharingBlockedByTeam?: boolean
  /** Always set; older hosts omit it, so clients must not write it to them (settings.update is strict). */
  workspaceCleanupPolicy: WorkspaceCleanupRules
  hostSettingOverrides: RuntimeHostDisplayLabelOverrides
  sourceControlAi: RuntimeClientSourceControlAi
  /** This host's Chat or CLI choice for new agents; null on a headless host nobody set one on. Absent on older hosts. */
  nativeChatDefaults: NativeChatDefaultSettings | null
  /** Windows host default for local projects without a saved runtime preference. Absent on older hosts. */
  localWindowsRuntimeDefault: GlobalWindowsRuntimeDefault
  /** Models directory and microphone stay host-private. */
  voice: Pick<VoiceSettings, 'enabled' | 'sttModel'>
  /** Not `notifications`: older paired browsers merge that key over their own switches. */
  hostNotifications: HostNotificationSettings
  /** Where a phone's Linear account setup goes (the "New projects open on" host); the phone reads it once
   *  when setup starts so a later change cannot move the key. Absent on older hosts. */
  trackerAccountHost: ExecutionHostId
} & ReportedHostOwnedSettings &
  RuntimeTaskSourceSettings

export function projectRuntimeClientSettingsDefaults(
  settings: Parameters<typeof hostNativeChatDefaults>[0] &
    Partial<Pick<GlobalSettings, 'localWindowsRuntimeDefault'>>,
  isHeadless: boolean
): Pick<RuntimeClientSettings, 'nativeChatDefaults' | 'localWindowsRuntimeDefault'> {
  return {
    nativeChatDefaults: hostNativeChatDefaults(settings, isHeadless),
    localWindowsRuntimeDefault: normalizeGlobalWindowsRuntimeDefault(
      settings.localWindowsRuntimeDefault
    )
  }
}

export type HostTerminalThemeSettingKey =
  | 'terminalThemeDark'
  | 'terminalThemeLight'
  | 'terminalUseSeparateLightTheme'

const HOST_TERMINAL_THEME_SETTING_KEYS: readonly HostTerminalThemeSettingKey[] = [
  'terminalThemeDark',
  'terminalThemeLight',
  'terminalUseSeparateLightTheme'
]

/** Generic settings.update replies omit host terminal themes unless updated, so v1.4.284 paired web tabs keep browser-local themes.
 *  Scroll to Bottom on Input and pinned placement are read-only for paired clients, so update replies never carry them and web tabs keep their own. */
export type RuntimeClientSettingsUpdateReply = Omit<
  RuntimeClientSettings,
  | HostTerminalThemeSettingKey
  | 'terminalScrollOnUserInput'
  | 'showPinnedWorktreesInGroups'
  | 'localWindowsRuntimeDefault'
> &
  Partial<Pick<RuntimeClientSettings, HostTerminalThemeSettingKey>>

export function projectRuntimeClientSettingsUpdateReply(
  reply: RuntimeClientSettings,
  updates: RuntimeClientSettingsUpdate
): RuntimeClientSettingsUpdateReply {
  const {
    terminalScrollOnUserInput: _terminalScrollOnUserInput,
    showPinnedWorktreesInGroups: _showPinnedWorktreesInGroups,
    localWindowsRuntimeDefault: _localWindowsRuntimeDefault,
    ...replyWithoutBrowserLocal
  } = reply
  if (HOST_TERMINAL_THEME_SETTING_KEYS.some((key) => updates[key] !== undefined)) {
    return replyWithoutBrowserLocal
  }
  const {
    terminalThemeDark: _terminalThemeDark,
    terminalThemeLight: _terminalThemeLight,
    terminalUseSeparateLightTheme: _terminalUseSeparateLightTheme,
    ...replyWithoutTerminalThemes
  } = replyWithoutBrowserLocal
  return replyWithoutTerminalThemes
}

/** The Source Control AI switch and saved per-action launch recipes (agent, prompt template, agent args), already migrated. */
export type RuntimeClientSourceControlAi = {
  /** Absent on older hosts, which read as on. */
  enabled: boolean
  actions: SourceControlAiActionDefaults
}

/** Safe paired projection: host labels only; filesystem defaults stay host-private. */
export type RuntimeHostDisplayLabelOverrides = Partial<
  Record<ExecutionHostId, { displayLabel: string }>
>

export type RuntimeClientSettingsUpdate = Pick<
  Partial<GlobalSettings>,
  | 'agentStatusHooksEnabled'
  | 'claudeSubagentNavigationEnabled'
  | 'botsEnabled'
  | 'defaultTuiAgent'
  | 'disabledTuiAgents'
  | 'agentDefaultArgs'
  | 'agentDefaultEnv'
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'visibleTaskProviders'
  | 'jiraIntegrationVisible'
  | 'linearIntegrationVisible'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'worktreeCardDetailsRow'
  | 'compactWorktreeCards'
  | 'minimaxGroupId'
  | 'minimaxUsageModels'
  | 'minimaxEndpoint'
  | 'zcodePlanSite'
  | 'prBotAuthorOverrides'
  | 'worktreeVisibilityDefaults'
  | 'machineName'
  | 'nativeChatPermissionMode'
  | 'nativeChatResumeWorkOnRestart'
  | 'botFollowUps'
  | 'nativeChatQueueFollowUps'
  | 'nativeChatCiResultLines'
  | 'antigravityChatNaming'
  | 'prAutoRefresh'
  | 'newTabMenuLayout'
  | 'floatingTerminalNewTabMenuLayout'
> & {
  workspaceCleanupPolicy?: WorkspaceCleanupRulesInput
  hostNotifications?: Partial<HostNotificationSettings>
} & Partial<HostOwnedSettings>

export function projectHostNotificationSettings(
  settings: NotificationSettings = getDefaultNotificationSettings()
): RuntimeClientSettings['hostNotifications'] {
  const { enabled, agentTaskComplete, agentNeedsInput, terminalBell } = settings
  return { enabled, agentTaskComplete, agentNeedsInput, terminalBell }
}

export function buildRuntimeClientSettingsPatch(
  beforeSettings: Parameters<typeof legacyLaunchTextUpdates>[0] &
    Pick<Partial<GlobalSettings>, 'workspaceCleanupPolicy' | 'notifications'>,
  updates: RuntimeClientSettingsUpdate,
  platform: NodeJS.Platform
): Partial<GlobalSettings> {
  const {
    agentDefaultArgs,
    agentDefaultEnv,
    hostNotifications,
    workspaceCleanupPolicy,
    ...otherUpdates
  } = updates
  return {
    ...otherUpdates,
    ...(workspaceCleanupPolicy !== undefined
      ? {
          workspaceCleanupPolicy: mergeWorkspaceCleanupRulesInput(
            beforeSettings.workspaceCleanupPolicy,
            workspaceCleanupPolicy
          )
        }
      : {}),
    ...(hostNotifications
      ? {
          notifications: {
            ...(beforeSettings.notifications ?? getDefaultNotificationSettings()),
            ...hostNotifications
          }
        }
      : {}),
    // An older client writes Arguments as it reads them, flag included.
    ...(agentDefaultArgs !== undefined || agentDefaultEnv !== undefined
      ? legacyLaunchTextUpdates(beforeSettings, { agentDefaultArgs, agentDefaultEnv }, platform)
      : {}),
    ...(updates.defaultTuiAgent !== undefined ? { newWorkspaceSetupOnly: false } : {}),
    ...(updates.agentDefaultSurface !== undefined ? { agentDefaultSurfaceChosen: true } : {})
  }
}
