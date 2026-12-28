// What a paired client reads and may write of this host's settings.

import type * as z from 'zod'
import { isBotsEnabled } from '../../../../shared/bots-switch'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ReportedHostOwnedSettings } from '../../../../shared/settings/host-owned-settings'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import {
  normalizeGlobalWindowsRuntimeDefault,
  type GlobalWindowsRuntimeDefault
} from '../../../../shared/execution-host/project-runtime-preference'
import { hostNativeChatDefaults } from '../../../../shared/native-chat/settings/native-chat-providers'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  mergeWorkspaceCleanupRulesInput,
  type WorkspaceCleanupRules
} from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { legacyLaunchTextUpdates } from '../../../../shared/agent-launch/choices/agent-launch-permission-updates'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type {
  HostNotificationSettings,
  NotificationSettings
} from '../../../../shared/notifications/notification-settings-types'
import type { SourceControlAiActionDefaults } from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiPrCreationDefaults } from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import type { NativeChatDefaultSettings } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  applyHostChatNamingUpdate,
  projectHostChatNamingSettings,
  type HostChatNamingSettings
} from '../../../../shared/settings/host-chat-naming-settings'
import type { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  withoutSettingsLeftOutOfUpdateReply,
  type ClientReadableSettings,
  type SettingLeftOutOfUpdateReply
} from './client-readable-settings'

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
  | 'worktreeVisibilityDefaults'
  | 'machineName'
  | 'nativeChatPermissionMode'
  | 'botFollowUps'
  | 'botCodeWork'
  | 'botQuestions'
  | 'nativeChatQueueFollowUps'
  | 'nativeChatCiResultLines'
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
} & ReportedHostOwnedSettings &
  ClientReadableSettings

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
 *  Settings marked `leftOutOfUpdateReply` are read-only for paired clients, so web tabs keep their own. */
export type RuntimeClientSettingsUpdateReply = Omit<
  RuntimeClientSettings,
  | HostTerminalThemeSettingKey
  | 'botsEnabled'
  | 'antigravityChatNaming'
  | 'chatNaming'
  | SettingLeftOutOfUpdateReply
  | 'localWindowsRuntimeDefault'
> &
  Partial<
    Pick<
      RuntimeClientSettings,
      HostTerminalThemeSettingKey | 'botsEnabled' | 'antigravityChatNaming' | 'chatNaming'
    >
  >

function omitCustomAgentEnvForNonDesktopCaller<T extends { env?: unknown }>(
  agents: readonly T[] | undefined
): readonly T[] | undefined {
  if (!Array.isArray(agents)) {
    return agents
  }
  return agents.map((agent) => {
    if (!Object.hasOwn(agent, 'env')) {
      return agent
    }
    const { env: _env, ...rest } = agent
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: env is optional on CustomAcpAgentConfig / CustomCliAgentConfig.
    return rest as T
  })
}

/** Strip desktop-only chatNaming and custom-agent env secrets from settings replies sent to non-desktop callers (#72122). */
export function omitChatNamingForNonDesktopCaller<
  T extends {
    chatNaming?: unknown
    customAcpAgents?: readonly { env?: unknown }[]
    customCliAgents?: readonly { env?: unknown }[]
  }
>(settings: T): T {
  const { chatNaming: _chatNaming, ...withoutNaming } = settings
  const next: Record<string, unknown> = Object.hasOwn(settings, 'chatNaming')
    ? { ...withoutNaming }
    : { ...settings }
  if (Array.isArray(settings.customAcpAgents)) {
    next.customAcpAgents = omitCustomAgentEnvForNonDesktopCaller(settings.customAcpAgents)
  }
  if (Array.isArray(settings.customCliAgents)) {
    next.customCliAgents = omitCustomAgentEnvForNonDesktopCaller(settings.customCliAgents)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only strips optional chatNaming and optional env keys from custom agent entries.
  return next as T
}

export function projectRuntimeClientSettingsUpdateReply(
  reply: RuntimeClientSettings,
  updates: RuntimeClientSettingsUpdate
): RuntimeClientSettingsUpdateReply {
  const {
    localWindowsRuntimeDefault: _localWindowsRuntimeDefault,
    botsEnabled,
    antigravityChatNaming,
    chatNaming,
    terminalThemeDark,
    terminalThemeLight,
    terminalUseSeparateLightTheme,
    ...rest
  } = withoutSettingsLeftOutOfUpdateReply(reply)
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
  /** Absent on older hosts, which read as all off. */
  prCreationDefaults?: SourceControlAiPrCreationDefaults
}

/** Safe paired projection: host labels only; filesystem defaults stay host-private. */
export type RuntimeHostDisplayLabelOverrides = Partial<
  Record<ExecutionHostId, { displayLabel: string }>
>

/** What `settings.update` accepts: its schema is the list. */
export type RuntimeClientSettingsUpdate = z.output<typeof SettingsUpdate>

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
    ...otherUpdates
  } = updates
  return {
    ...otherUpdates,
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
