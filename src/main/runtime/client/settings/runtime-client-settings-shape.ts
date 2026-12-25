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
  normalizeProxyBypassRules,
  normalizeProxyUrl
} from '../../../../shared/network/network-proxy'
import {
  applyHostChatNamingUpdate,
  projectHostChatNamingSettings
} from '../../../../shared/settings/host-chat-naming-settings'
import type { RuntimeClientSettings } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import type { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  withoutSettingsLeftOutOfUpdateReply,
  type SettingLeftOutOfUpdateReply
} from './client-readable-settings'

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
  platform: NodeJS.Platform,
  options?: { headless?: boolean }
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
  const normalizedProxy =
    httpProxyUrl !== undefined
      ? normalizeProxyUrl(httpProxyUrl, { headless: options?.headless })
      : null
  if (normalizedProxy !== null && !normalizedProxy.ok) {
    throw new Error(normalizedProxy.message)
  }
  return {
    ...otherUpdates,
    ...(normalizedProxy !== null ? { httpProxyUrl: normalizedProxy.value } : {}),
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
