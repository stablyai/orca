import { subscribeStructuredAgentSessionMethod } from '@/runtime/native-chat/requests/structured-agent-session-subscriptions'
import type {
  NativeChatFindInput,
  NativeChatFindOutcome
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'

export async function runNativeChatFind(
  target: RuntimeClientTarget,
  params: { sessionId: string; input: NativeChatFindInput },
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  signal?.throwIfAborted()
  const result = Promise.withResolvers<NativeChatFindOutcome>()
  let unsubscribe: (() => void) | undefined
  let finished = false
  void subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.find',
    params,
    result.resolve,
    result.reject,
    () => result.reject(new Error('Chat search connection closed'))
  ).then((stream) => {
    if (finished) {
      stream.unsubscribe()
    } else {
      unsubscribe = stream.unsubscribe
    }
  }, result.reject)
  try {
    return await waitForPromiseWithSignal(result.promise, signal)
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return { unsupported: true }
    }
    throw error
  } finally {
    finished = true
    unsubscribe?.()
  }
}
