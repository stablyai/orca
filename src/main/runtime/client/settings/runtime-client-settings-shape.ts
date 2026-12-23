// What a paired client reads and may write of this host's settings.

import { assertCurrentGitHubSavedFilters } from '../../../../shared/work-items/github-saved-filters'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type {
  HostOwnedSettings,
  ReportedHostOwnedSettings
} from '../../../../shared/settings/host-owned-settings'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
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
import type { NativeChatDefaultSettings } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'

export type RuntimeClientSettingsStore = Pick<
  RuntimeStore,
  'getSettings' | 'updateSettings' | 'runDurableMutation' | 'flushPendingOrThrowAsync'
>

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
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'githubSavedFilters'
  | 'visibleTaskProviders'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'worktreeCardStyleInSettings'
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
  /** Models directory and microphone stay host-private. */
  voice: Pick<VoiceSettings, 'enabled' | 'sttModel'>
  /** Not `notifications`: older paired browsers merge that key over their own switches. */
  hostNotifications: HostNotificationSettings
  /** Where a phone's Linear account setup goes (the "New projects open on" host); the phone reads it once
   *  when setup starts so a later change cannot move the key. Absent on older hosts. */
  trackerAccountHost: ExecutionHostId
} & ReportedHostOwnedSettings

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
 *  Scroll to Bottom on Input is read-only for paired clients, so update replies never carry it and older web tabs keep their own. */
export type RuntimeClientSettingsUpdateReply = Omit<
  RuntimeClientSettings,
  HostTerminalThemeSettingKey | 'terminalScrollOnUserInput' | 'githubSavedFilters'
> &
  Partial<Pick<RuntimeClientSettings, HostTerminalThemeSettingKey | 'githubSavedFilters'>>

export function projectRuntimeClientSettingsUpdateReply(
  reply: RuntimeClientSettings,
  updates: RuntimeClientSettingsUpdate
): RuntimeClientSettingsUpdateReply {
  const {
    terminalScrollOnUserInput: _terminalScrollOnUserInput,
    githubSavedFilters,
    ...replyWithoutScroll
  } = reply
  // Older browsers persist every field of an unrelated update reply.
  const projected =
    updates.githubSavedFilters === undefined
      ? replyWithoutScroll
      : { ...replyWithoutScroll, githubSavedFilters }
  if (HOST_TERMINAL_THEME_SETTING_KEYS.some((key) => updates[key] !== undefined)) {
    return projected
  }
  const {
    terminalThemeDark: _terminalThemeDark,
    terminalThemeLight: _terminalThemeLight,
    terminalUseSeparateLightTheme: _terminalUseSeparateLightTheme,
    ...replyWithoutTerminalThemes
  } = projected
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
  | 'githubSavedFilters'
  | 'visibleTaskProviders'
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
  | 'nativeChatQueueFollowUps'
  | 'nativeChatCiResultLines'
  | 'antigravityChatNaming'
  | 'prAutoRefresh'
  | 'newTabMenuLayout'
  | 'floatingTerminalNewTabMenuLayout'
> & {
  expectedGitHubSavedFilters?: GlobalSettings['githubSavedFilters']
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
    Pick<
      Partial<GlobalSettings>,
      'workspaceCleanupPolicy' | 'notifications' | 'githubSavedFilters'
    >,
  updates: RuntimeClientSettingsUpdate,
  platform: NodeJS.Platform
): Partial<GlobalSettings> {
  const {
    agentDefaultArgs,
    agentDefaultEnv,
    hostNotifications,
    workspaceCleanupPolicy,
    expectedGitHubSavedFilters,
    ...otherUpdates
  } = updates
  assertCurrentGitHubSavedFilters(beforeSettings.githubSavedFilters, expectedGitHubSavedFilters)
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
