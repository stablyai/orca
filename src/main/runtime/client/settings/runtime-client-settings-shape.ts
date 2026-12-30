// What a paired client reads and may write of this host's settings.

import type * as z from 'zod'
import { isBotsEnabled } from '../../../../shared/bots-switch'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { normalizeGlobalWindowsRuntimeDefault } from '../../../../shared/execution-host/project-runtime-preference'
import { hostNativeChatDefaults } from '../../../../shared/native-chat/settings/native-chat-providers'
import { mergeWorkspaceCleanupRulesInput } from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { legacyLaunchTextUpdates } from '../../../../shared/agent-launch/choices/agent-launch-permission-updates'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type { NotificationSettings } from '../../../../shared/notifications/notification-settings-types'
import {
  applyHostChatNamingUpdate,
  projectHostChatNamingSettings
} from '../../../../shared/settings/host-chat-naming-settings'
import type { RuntimeClientSettings } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import type { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import type { SettingLeftOutOfUpdateReply } from '#shared/rpc-contract/client-ui/client-readable-setting-declarations'
import { withoutSettingsLeftOutOfUpdateReply } from './client-readable-settings'

/** Which Orca cloud services this host registered; hosts that predate them register none. */
export type RuntimeSharingServicePresence = {
  artifacts(): boolean
  skills(): boolean
}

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
  | 'newChatsStartIn'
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
    newChatsStartIn: _newChatsStartIn,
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
    updates.workspaceLineagePolicy !== undefined ||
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
