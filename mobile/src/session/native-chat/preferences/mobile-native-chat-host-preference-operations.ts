import type { GlobalSettings } from '../../../../../src/shared/settings/global-settings-types'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../../../transport/rpc/rpc-operation-contract'
import { connectionHostSettingsRead } from '../../../query/host-settings-query'
import { settingsMember, settingsField } from '../../../settings/mobile-settings-projection'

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

export const botQueueFollowUpsRead = connectionHostSettingsRead(
  bindDeferredRpcOperation(
    defineRpcOperation({
      name: 'settings.bot-follow-up-behavior-or-skip',
      method: 'settings.get',
      acceptance: 'success-result-or-skip',
      barrier: 'after-caller-barrier',
      read: (raw: unknown) => {
        const settings = raw == null ? undefined : settingsMember(raw)
        const value = settings == null ? undefined : settingsField(settings, 'botFollowUps')
        return {
          compatible: true as const,
          variant: 'bot-follow-up-behavior' as const,
          value: value === 'queue' || value === 'steer' ? value === 'queue' : null,
          salvage: { droppedPaths: [], droppedCount: 0 }
        }
      }
    })
  )
)

function reportedSwitchRead<Variant extends string>(
  name: string,
  key: keyof GlobalSettings,
  variant: Variant
) {
  return connectionHostSettingsRead(
    bindDeferredRpcOperation(
      defineRpcOperation({
        name,
        method: 'settings.get',
        acceptance: 'success-result-or-skip',
        barrier: 'after-caller-barrier',
        read: reportedBooleanSettingReader(key, variant)
      })
    )
  )
}

export const nativeChatQueueFollowUpsRead = reportedSwitchRead(
  'settings.native-chat-follow-up-behavior-or-skip',
  'nativeChatQueueFollowUps',
  'follow-up-behavior'
)
export const nativeChatCiResultLinesRead = reportedSwitchRead(
  'settings.native-chat-ci-result-lines-or-skip',
  'nativeChatCiResultLines',
  'ci-result-lines'
)
export const nativeChatBareGitHubReferencesRead = reportedSwitchRead(
  'settings.native-chat-bare-github-references-or-skip',
  'nativeChatLinkBareGitHubReferences',
  'bare-github-references'
)
export const nativeChatTurnDiffsRead = reportedSwitchRead(
  'settings.native-chat-turn-diffs-or-skip',
  'nativeChatTurnDiffSummary',
  'turn-diffs'
)

// Replies with the host's settings after the write; the change event then updates every open chat.
export const nativeChatQueueFollowUpsWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.update-native-chat-follow-up-behavior-or-skip',
    method: 'settings.update',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: reportedBooleanSettingReader('nativeChatQueueFollowUps', 'follow-up-behavior')
  })
)
