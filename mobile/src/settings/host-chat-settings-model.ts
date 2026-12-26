import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type HostOwnedSettings
} from '../../../src/shared/settings/host-owned-settings'
import { settingsField } from './mobile-settings-projection'

export type HostChatSwitchKey =
  | 'nativeChatAutoName'
  | 'nativeChatAutoContinueAfterUsageLimit'
  | 'nativeChatIdleCompaction'

export type HostAgentSettingKey =
  | 'agentDefaultSurface'
  | 'codexShareHistoryAcrossAccounts'
  | 'nativeChatInheritShellEnvironment'
  | 'nativeChatShellEnvironmentVariables'

export type HostChatSettingKey =
  | HostChatSwitchKey
  | 'nativeChatIdleStopMinutes'
  | HostAgentSettingKey

export const HOST_CHAT_SWITCH_KEYS: readonly HostChatSwitchKey[] = [
  'nativeChatAutoName',
  'nativeChatAutoContinueAfterUsageLimit',
  'nativeChatIdleCompaction'
]

const HOST_CHAT_SETTING_KEYS: readonly HostChatSettingKey[] = [
  ...HOST_CHAT_SWITCH_KEYS,
  'nativeChatIdleStopMinutes',
  'agentDefaultSurface',
  'codexShareHistoryAcrossAccounts',
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables'
]

export type HostChatSettings = Partial<Pick<HostOwnedSettings, HostChatSettingKey>>

function copyAccepted<K extends HostChatSettingKey>(
  record: Readonly<Record<string, unknown>>,
  key: K,
  result: HostChatSettings
): void {
  const value = hostAcceptsSettingWrite(record, key) ? readHostOwnedSetting(record, key) : undefined
  if (value !== undefined) {
    result[key] = value
  }
}

/** The settings this host both reports and accepts; an older host leaves the rest out, so their rows hide. */
export function hostChatSettings(settings: unknown): HostChatSettings {
  if (settings === null || typeof settings !== 'object') {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a non-null object; every field is parsed by its schema below.
  const record = settings as Readonly<Record<string, unknown>>
  const result: HostChatSettings = {}
  for (const key of HOST_CHAT_SETTING_KEYS) {
    copyAccepted(record, key, result)
  }
  return result
}

/** The settings member of a settings.get / settings.update reply, or undefined. */
export function hostChatSettingsFromReply(reply: unknown): HostChatSettings {
  return hostChatSettings(settingsField(reply, 'settings'))
}
