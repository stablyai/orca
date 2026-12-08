import type { FeishuLocalState, FeishuLocalStatus } from '../../shared/bots/feishu-local'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import type { Binding } from './feishu-binding'
import type { FeishuStore } from './feishu-store-ops'
import { feishuConnectionStatus } from './feishu-connection-status'

export async function feishuConnectionState(
  binding: Binding,
  inbox: Pick<FeishuStore, 'lastRefused' | 'needsReview'>,
  phase: FeishuLocalStatus,
  deliveryRetry: 'retrying' | 'upload-permission' | null,
  pairingText: string | undefined,
  botActive: boolean
): Promise<FeishuLocalState> {
  const [lastRefused, needsReview] = await Promise.all([
    inbox.lastRefused(binding.account),
    inbox.needsReview(binding.account)
  ])
  const { status, listenerStatus } = feishuConnectionStatus({
    binding,
    phase,
    needsReview,
    botActive,
    deliveryRetry
  })
  return {
    method: binding.profile === null ? 'sdk' : 'cli',
    ...(binding.profile === null ? {} : { profile: binding.profile }),
    appId: binding.app,
    dmAllowlist: binding.dmAllowlist,
    ...(binding.group ? { group: binding.group } : {}),
    lastRefused,
    status,
    ...(listenerStatus ? { listenerStatus } : {}),
    ...((status === 'pairing' || status === 'verification-failed') && pairingText !== undefined
      ? { pairingText }
      : {})
  }
}

export function watchFeishuConversations(
  runtime: OrcaRuntimeService,
  binding: Binding,
  wake: () => void
): (() => void) | undefined {
  if (!binding.owner) {
    return undefined
  }
  return runtime.getExternalConversationSeam()?.watch(runtimeConversationHost(runtime), (event) => {
    if (
      event.kind === 'turn-ended' &&
      (event.conversation.source === 'feishu-local' || event.conversation.source === 'feishu-group')
    ) {
      wake()
    }
  })
}
