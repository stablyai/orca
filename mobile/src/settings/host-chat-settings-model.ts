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

/** Workspace and Git defaults the same computer applies when it creates or deletes a workspace. */
export type HostWorkspaceSettingKey =
  | 'nestWorkspaces'
  | 'refreshLocalBaseRefOnWorktreeCreate'
  | 'branchPrefix'
  | 'branchPrefixCustom'
  | 'deleteOrcaChatsWithWorkspace'
  | 'deleteAgentTranscriptsWithWorkspace'
  | 'deleteChatHistoryWithWorkspace'

export type HostChatSettingKey =
  | HostChatSwitchKey
  | 'nativeChatIdleStopMinutes'
  | HostWorkspaceSettingKey

export const HOST_CHAT_SWITCH_KEYS: readonly HostChatSwitchKey[] = [
  'nativeChatAutoName',
  'nativeChatAutoContinueAfterUsageLimit',
  'nativeChatIdleCompaction'
]

const HOST_WORKSPACE_SETTING_KEYS: readonly HostWorkspaceSettingKey[] = [
  'nestWorkspaces',
  'refreshLocalBaseRefOnWorktreeCreate',
  'branchPrefix',
  'branchPrefixCustom',
  'deleteOrcaChatsWithWorkspace',
  'deleteAgentTranscriptsWithWorkspace',
  'deleteChatHistoryWithWorkspace'
]

export const HOST_CHAT_SETTING_KEYS: readonly HostChatSettingKey[] = [
  ...HOST_CHAT_SWITCH_KEYS,
  'nativeChatIdleStopMinutes',
  ...HOST_WORKSPACE_SETTING_KEYS
]

export type HostChatSettings = Partial<Pick<HostOwnedSettings, HostChatSettingKey>> & {
  /** The host applied a history cleanup change it has not saved yet. */
  historyCleanupUnsaved?: true
}

/** The chat settings this host both reports and accepts; an older host leaves the rest out, so their rows hide. */
export function hostChatSettings(settings: unknown): HostChatSettings {
  if (settings === null || typeof settings !== 'object') {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a non-null object; every field is parsed by its schema below.
  const record = settings as Readonly<Record<string, unknown>>
  const result: HostChatSettings = {}
  for (const key of HOST_CHAT_SETTING_KEYS) {
    copyAcceptedSetting(record, key, result)
  }
  if (record.historyCleanupUnsaved === true) {
    result.historyCleanupUnsaved = true
  }
  return result
}

function copyAcceptedSetting<K extends HostChatSettingKey>(
  record: Readonly<Record<string, unknown>>,
  key: K,
  into: HostChatSettings
): void {
  const value = hostAcceptsSettingWrite(record, key) ? readHostOwnedSetting(record, key) : undefined
  if (value !== undefined) {
    into[key] = value
  }
}

/** The settings member of a settings.get / settings.update reply, or undefined. */
export function hostChatSettingsFromReply(reply: unknown): HostChatSettings {
  return hostChatSettings(settingsField(reply, 'settings'))
}
