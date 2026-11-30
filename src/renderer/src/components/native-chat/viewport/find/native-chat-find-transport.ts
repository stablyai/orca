import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type {
  NativeChatFindArgs,
  NativeChatFindInput,
  NativeChatFindOutcome
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

type FindRequest =
  | { method: 'nativeChat.find'; params: NativeChatFindArgs }
  | { method: 'agentSession.find'; params: { sessionId: string; input: NativeChatFindInput } }

export async function runNativeChatFind(
  target: RuntimeClientTarget,
  { method, params }: FindRequest,
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined
    let finished = false
    function settle(): boolean {
      if (finished) {
        return false
      }
      finished = true
      signal?.removeEventListener('abort', abort)
      unsubscribe?.()
      return true
    }
    function abort(): void {
      if (settle()) {
        reject(signal?.reason)
      }
    }
    function fail(error: unknown): void {
      if (!settle()) {
        return
      }
      if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
        resolve({ unsupported: true })
      } else {
        reject(error)
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    void subscribeRuntimeRpc(target, method, params, {
      onEvent: (result) => {
        if (settle()) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- The find RPC emits one typed outcome.
          resolve(result as NativeChatFindOutcome)
        }
      },
      onError: fail,
      onClose: () => fail(new Error('Chat search connection closed'))
    }).then((stream) => {
      if (finished) {
        stream.unsubscribe()
      } else {
        unsubscribe = stream.unsubscribe
      }
    }, fail)
  })
}
