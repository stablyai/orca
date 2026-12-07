import type {
  ClaudeRateLimitResetResult,
  UseClaudeResetGrantRequest
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CLAUDE_RESET_GRANT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'

// Why: the host waits on the 25s reset POST and then refetches Claude usage.
const HOST_RESET_TIMEOUT_MS = 60_000

export function hostSupportsClaudeResetGrant(environmentId: string): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(environmentId, CLAUDE_RESET_GRANT_RUNTIME_CAPABILITY)
}

export async function redeemHostClaudeResetGrant(
  environmentId: string,
  request: UseClaudeResetGrantRequest
): Promise<ClaudeRateLimitResetResult> {
  const result = await callRuntimeRpc(
    { kind: 'environment', environmentId },
    'accounts.useClaudeResetGrant',
    request,
    { timeoutMs: HOST_RESET_TIMEOUT_MS }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC handler returns ClaudeRateLimitResetResult.
  return result as ClaudeRateLimitResetResult
}
