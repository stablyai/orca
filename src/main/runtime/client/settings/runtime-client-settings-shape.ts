// What a paired client reads and may write of this host's settings.

import { isBotsEnabled } from '../../../../shared/bots-switch'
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
import type { NativeChatDefaultSettings } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  normalizeProxyBypassRules,
  normalizeProxyUrl
} from '../../../../shared/network/network-proxy'
import {
  applyHostChatNamingUpdate,
  projectHostChatNamingSettings,
  type HostChatNamingSettings,
  type HostChatNamingUpdate
} from '../../../../shared/settings/host-chat-naming-settings'

/** Which Orca cloud services this host registered; hosts that predate them register none. */
export type RuntimeSharingServicePresence = {
  artifacts(): boolean
  skills(): boolean
}

export type RuntimeClientSettings = Pick<
  GlobalSettings,
  | 'botsEnabled'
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
  | 'visibleTaskProviders'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'skillsPageAvailable'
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
  | 'nativeChatLinkBareGitHubReferences'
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
  /** This host's conversationName recipe, model override, and custom naming command. Projected only for paired desktop callers (#72122). */
  chatNaming?: HostChatNamingSettings
  /** Where a phone's Linear account setup goes (the "New projects open on" host); the phone reads it once
   *  when setup starts so a later change cannot move the key. Absent on older hosts. */
  trackerAccountHost: ExecutionHostId
} & ReportedHostOwnedSettings

export function projectRuntimeClientSettingsDefaults(
  settings: Parameters<typeof hostNativeChatDefaults>[0] &
    Partial<
      Pick<
        GlobalSettings,
        'localWindowsRuntimeDefault' | 'botsEnabled' | 'sourceControlAi' | 'commitMessageAi'
      >
    >,
  isHeadless: boolean
): Pick<
  RuntimeClientSettings,
  'nativeChatDefaults' | 'localWindowsRuntimeDefault' | 'botsEnabled' | 'chatNaming'
> {
  return {
    botsEnabled: isBotsEnabled(settings),
    nativeChatDefaults: hostNativeChatDefaults(settings, isHeadless),
    localWindowsRuntimeDefault: normalizeGlobalWindowsRuntimeDefault(
      settings.localWindowsRuntimeDefault
    ),
    chatNaming: projectHostChatNamingSettings(settings)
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

/** Paired web tabs merge generic settings.update replies into local settings. Only echo bots, themes, and chat naming when edited.
 *  Scroll to Bottom on Input, pinned placement and bare #123 linking are read-only for paired clients, so update replies never carry them and web tabs keep their own. */
export type RuntimeClientSettingsUpdateReply = Omit<
  RuntimeClientSettings,
  | HostTerminalThemeSettingKey
  | 'botsEnabled'
  | 'antigravityChatNaming'
  | 'chatNaming'
  | 'terminalScrollOnUserInput'
  | 'showPinnedWorktreesInGroups'
  | 'nativeChatLinkBareGitHubReferences'
  | 'localWindowsRuntimeDefault'
> &
  Partial<
    Pick<
      RuntimeClientSettings,
      HostTerminalThemeSettingKey | 'botsEnabled' | 'antigravityChatNaming' | 'chatNaming'
    >
  >

/** Strip desktop-only chatNaming from settings replies sent to non-desktop callers (#72122). */
export function omitChatNamingForNonDesktopCaller<T extends { chatNaming?: unknown }>(
  settings: T
): T {
  if (!Object.hasOwn(settings, 'chatNaming')) {
    return settings
  }
  const { chatNaming: _chatNaming, ...rest } = settings
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chatNaming is optional on T.
  return rest as T
}

export function projectRuntimeClientSettingsUpdateReply(
  reply: RuntimeClientSettings,
  updates: RuntimeClientSettingsUpdate
): RuntimeClientSettingsUpdateReply {
  const {
    terminalScrollOnUserInput: _terminalScrollOnUserInput,
    showPinnedWorktreesInGroups: _showPinnedWorktreesInGroups,
    nativeChatLinkBareGitHubReferences: _nativeChatLinkBareGitHubReferences,
    localWindowsRuntimeDefault: _localWindowsRuntimeDefault,
    botsEnabled,
    antigravityChatNaming,
    chatNaming,
    terminalThemeDark,
    terminalThemeLight,
    terminalUseSeparateLightTheme,
    ...rest
  } = reply
  return {
    ...rest,
    ...(updates.botsEnabled !== undefined ? { botsEnabled } : {}),
    ...(updates.antigravityChatNaming !== undefined ? { antigravityChatNaming } : {}),
    ...(updates.chatNaming !== undefined && chatNaming !== undefined ? { chatNaming } : {}),
    ...(HOST_TERMINAL_THEME_SETTING_KEYS.some((key) => updates[key] !== undefined)
      ? { terminalThemeDark, terminalThemeLight, terminalUseSeparateLightTheme }
      : {})
  }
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
  | 'botFollowUps'
  | 'nativeChatQueueFollowUps'
  | 'nativeChatCiResultLines'
  | 'prAutoRefresh'
  | 'newTabMenuLayout'
  | 'floatingTerminalNewTabMenuLayout'
> & {
  workspaceCleanupPolicy?: WorkspaceCleanupRulesInput
  hostNotifications?: Partial<HostNotificationSettings>
  chatNaming?: HostChatNamingUpdate
} & Partial<HostOwnedSettings>

export function projectHostNotificationSettings(
  settings: NotificationSettings = getDefaultNotificationSettings()
): RuntimeClientSettings['hostNotifications'] {
  const { enabled, agentTaskComplete, agentNeedsInput, terminalBell } = settings
  return { enabled, agentTaskComplete, agentNeedsInput, terminalBell }
}

export function runtimeClientSettingsUpdateMovesWorktreeRoots(
  updates: RuntimeClientSettingsUpdate
): boolean {
  return (
    updates.worktreeVisibilityDefaults !== undefined ||
    updates.nestWorkspaces !== undefined ||
    updates.workspaceDir !== undefined
  )
}

export function buildRuntimeClientSettingsPatch(
  beforeSettings: Parameters<typeof legacyLaunchTextUpdates>[0] &
    Pick<
      Partial<GlobalSettings>,
      'workspaceCleanupPolicy' | 'notifications' | 'sourceControlAi' | 'commitMessageAi'
    >,
  updates: RuntimeClientSettingsUpdate,
  platform: NodeJS.Platform
): Partial<GlobalSettings> {
  const {
    agentDefaultArgs,
    agentDefaultEnv,
    hostNotifications,
    workspaceCleanupPolicy,
    chatNaming,
    httpProxyUrl,
    httpProxyBypassRules,
    ...otherUpdates
  } = updates
  const normalizedProxy = httpProxyUrl !== undefined ? normalizeProxyUrl(httpProxyUrl) : null
  return {
    ...otherUpdates,
    ...(normalizedProxy !== null
      ? { httpProxyUrl: normalizedProxy.ok ? normalizedProxy.value : '' }
      : {}),
    ...(httpProxyBypassRules !== undefined
      ? { httpProxyBypassRules: normalizeProxyBypassRules(httpProxyBypassRules) }
      : {}),
    ...(chatNaming !== undefined
      ? { sourceControlAi: applyHostChatNamingUpdate(beforeSettings, chatNaming) }
      : {}),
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
