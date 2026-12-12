import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { withStructuredSessionRestoreTimeout } from '@/lib/agent-session/open/structured-session-restore'
import { STRUCTURED_AGENT_SESSION_CHECK_SCOPED_REVEAL_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type ScopedRevealRefusal = {
  ok: false
  chatUnavailable?: 'archived' | 'not-found' | 'unsupported' | 'workspace-missing'
  refusal?: { code: string }
}
type ScopedRevealReply =
  | { ok: true; sessionId: string; workspaceId: string; readable: boolean }
  | ScopedRevealRefusal

export async function preparePluginChatRecovery(
  request: { requestId: string; workspaceId: string; orcaSessionId: string },
  workspaceId: string,
  target: RuntimeClientTarget,
  signal: AbortSignal
) {
  const paired = target.kind === 'environment'
  const proof = paired
    ? await withStructuredSessionRestoreTimeout(
        runtimeEnvironmentCapabilityProof(
          target.environmentId,
          STRUCTURED_AGENT_SESSION_CHECK_SCOPED_REVEAL_RUNTIME_CAPABILITY,
          5_000
        ),
        { signal }
      )
    : undefined
  if (proof && !proof.supported) {
    return null
  }
  const params = {
    sessionId: request.orcaSessionId,
    viewOnlyWorkspaceId: workspaceId,
    ...(paired
      ? {
          navigation: 'caller',
          ...(request.workspaceId.startsWith('identity:')
            ? { viewOnlyWorkspaceSelector: request.workspaceId }
            : {})
        }
      : { localPluginChatOpenRequestId: request.requestId })
  }
  const options = {
    timeoutMs: 5_000,
    signal,
    abortableLocal: true,
    wake: false,
    ...(proof
      ? {
          skipCompatibilityCheck: true,
          expectedEnvironmentRuntimeId: proof.runtimeId,
          expectedEnvironmentPairingRevision: proof.pairingRevision
        }
      : {})
  }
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
