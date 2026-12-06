import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../transport/rpc/rpc-operation-contract'
import { hostChatSettingsFromReply, type HostChatSettings } from './host-chat-settings-model'

const hostChatSettingsReader: RpcCompatibleReader<
  unknown,
  'host-chat-settings',
  HostChatSettings
> = (raw) => ({
  compatible: true,
  variant: 'host-chat-settings',
  value: hostChatSettingsFromReply(raw),
  salvage: { droppedPaths: [], droppedCount: 0 }
})

export const hostChatSettingsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.host-chat-settings-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: hostChatSettingsReader
  })
)

// Replies with the host's settings after the write, so the screen shows what the host kept.
export const hostChatSettingWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.update-host-chat-setting-or-skip',
    method: 'settings.update',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: hostChatSettingsReader
  })
)
