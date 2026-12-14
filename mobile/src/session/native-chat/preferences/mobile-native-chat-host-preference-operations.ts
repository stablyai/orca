import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../../../transport/rpc/rpc-operation-contract'
import { connectionHostSettingsRead } from '../../../query/host-settings-query'
import { settingsMember, settingsField } from '../../../settings/mobile-settings-projection'
import { hostNewChatPermissionSettings } from '../../../../../src/shared/agent-launch/permissions/agent-chat-permission-host-support'
import type { NewChatPermissionSettings } from '../../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode'

// Missing reports let the caller tell an older host's absence from a reported value.
function reportedBooleanSettingReader<Variant extends string>(
  key: string,
  variant: Variant
): RpcCompatibleReader<unknown, Variant, boolean | null> {
  return (raw) => {
    const settings = raw == null ? undefined : settingsMember(raw)
    const value = settings == null ? undefined : settingsField(settings, key)
    return {
      compatible: true,
      variant,
      value: typeof value === 'boolean' ? value : null,
      salvage: { droppedPaths: [], droppedCount: 0 }
    }
  }
}

const rawQueueFollowUpsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.native-chat-follow-up-behavior-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: reportedBooleanSettingReader('nativeChatQueueFollowUps', 'follow-up-behavior')
  })
)
export const nativeChatQueueFollowUpsRead = connectionHostSettingsRead(rawQueueFollowUpsRead)

const rawCiResultLinesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.native-chat-ci-result-lines-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: reportedBooleanSettingReader('nativeChatCiResultLines', 'ci-result-lines')
  })
)
export const nativeChatCiResultLinesRead = connectionHostSettingsRead(rawCiResultLinesRead)

const newChatPermissionReader: RpcCompatibleReader<
  unknown,
  'new-chat-permission',
  NewChatPermissionSettings
> = (raw) => ({
  compatible: true,
  variant: 'new-chat-permission',
  value: hostNewChatPermissionSettings(raw == null ? undefined : settingsMember(raw)),
  salvage: { droppedPaths: [], droppedCount: 0 }
})

const rawNewChatPermissionRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.native-chat-new-chat-permission-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: newChatPermissionReader
  })
)
export const nativeChatNewChatPermissionRead = connectionHostSettingsRead(rawNewChatPermissionRead)
