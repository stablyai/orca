import { useMemo } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { NativeChatFindOutcome } from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { NativeChatFindSearch } from './use-native-chat-host-find'

export function useStructuredNativeChatFind(
  target: RuntimeClientTarget,
  sessionId: string,
  revision: unknown
): NativeChatFindSearch {
  const environmentId = target.kind === 'environment' ? target.environmentId : undefined
  const run = useMemo<NativeChatFindSearch['run']>(
    () => (input, signal) =>
      callRuntimeRpc<NativeChatFindOutcome>(
        environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
        'agentSession.find',
        { sessionId, input },
        { signal, background: true, timeoutMs: 60_000 }
      ).catch((error: unknown) => {
        if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          return { unsupported: true }
        }
        throw error
      }),
    [environmentId, sessionId]
  )
  return { run, revision }
}
