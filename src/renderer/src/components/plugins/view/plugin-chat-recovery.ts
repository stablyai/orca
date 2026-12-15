import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

type ScopedRevealRefusal = {
  ok: false
  chatUnavailable?: 'archived' | 'not-found' | 'unsupported' | 'workspace-missing'
  refusal?: { code: string }
}
type ScopedRevealReply =
  | { ok: true; sessionId: string; workspaceId: string; readable: boolean; frameSeq?: number }
  | ScopedRevealRefusal

export function preparePluginChatRecovery(
  request: { requestId: string; orcaSessionId: string },
  workspaceId: string,
  signal: AbortSignal
) {
  const target = { kind: 'local' } as const
  const params = {
    sessionId: request.orcaSessionId,
    viewOnlyWorkspaceId: workspaceId,
    localPluginChatOpenRequestId: request.requestId
  }
  const options = { timeoutMs: 5_000, signal, abortableLocal: true }
  return {
    check: () =>
      callRuntimeRpc<{ ok: true } | ScopedRevealRefusal>(
        target,
        'agentSession.checkScopedReveal',
        params,
        options
      ),
    reveal: () => callRuntimeRpc<ScopedRevealReply>(target, 'agentSession.reveal', params, options)
  }
}
