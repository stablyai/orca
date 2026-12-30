import { appStoreActions } from '@/store/actions'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type NativeChatAccountUsageModalRequest = {
  /** The chat `/usage` was typed in; the modal reads the account that chat runs on. */
  provider: string
  sessionId: string
  target: RuntimeClientTarget
}

export function openNativeChatAccountUsageModal(request: NativeChatAccountUsageModalRequest): void {
  appStoreActions.openModal('chat-account-usage', {
    provider: request.provider,
    sessionId: request.sessionId,
    target: request.target
  })
}

export function readNativeChatAccountUsageModalRequest(
  data: Record<string, unknown>
): NativeChatAccountUsageModalRequest | null {
  const { sessionId, target } = data
  const provider = typeof data.provider === 'string' ? data.provider : 'codex'
  if (typeof sessionId !== 'string' || typeof target !== 'object' || target === null) {
    return null
  }
  if ('kind' in target && target.kind === 'local') {
    return { sessionId, provider, target: { kind: 'local' } }
  }
  if (
    'kind' in target &&
    target.kind === 'environment' &&
    'environmentId' in target &&
    typeof target.environmentId === 'string'
  ) {
    return {
      sessionId,
      provider,
      target: { kind: 'environment', environmentId: target.environmentId }
    }
  }
  return null
}
