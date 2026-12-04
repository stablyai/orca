import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { CodexAppServerRpc } from '../../app-server/codex-app-server-session'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import {
  CodexUsageApiKeyAuthError,
  mapCodexRpcRateLimits,
  type CodexAccountUsageRead,
  type RpcRateLimitsResponse
} from '../../../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import { readCodexAccountRateLimits } from '../../../rate-limits/providers/codex/codex-rate-limit-window-classification'
import {
  runCodexProviderAppServer,
  type CodexProviderInvocationDeps
} from './codex-provider-session-rename'
import type { CodexSession } from './codex-structured-session-state'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

const USAGE_RPC_TIMEOUT_MS = 10_000
const COLD_USAGE_TIMEOUT_MS = 30_000

async function readUsage(
  request: CodexAppServerRpc['request']
): Promise<Omit<CodexAccountUsageRead, 'live'> & { rawLimits: unknown }> {
  const accountReply = await request('account/read', {}, { timeoutMs: USAGE_RPC_TIMEOUT_MS })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Codex's account/read response owns the account envelope.
  const { account } = (accountReply ?? {}) as Pick<CodexAccountUsageRead, 'account'>
  if (account?.type === 'apiKey') {
    throw new CodexUsageApiKeyAuthError()
  }
  const limits = await request('account/rateLimits/read', {}, { timeoutMs: USAGE_RPC_TIMEOUT_MS })
  const core = readCodexAccountRateLimits(limits)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the existing mapper reads Codex's optional rate-limit response fields.
  const response = (limits ?? {}) as RpcRateLimitsResponse
  return {
    account,
    rateLimits: mapCodexRpcRateLimits(core ? { ...response, rateLimits: core } : response),
    rawLimits: limits
  }
}

/** A chat running on `record.accountHome` reads on its own connection; otherwise that home is read
 *  through a short-lived app-server launched as the chat is, without resuming the thread. */
export function readCodexSessionAccountUsage(
  sessions: Map<string, CodexSession>,
  readInvocation: () => CodexProviderInvocationDeps | undefined,
  now: () => number = Date.now
): NonNullable<StructuredAgentSessionAdapter['readAccountUsage']> {
  return async (record, signal) => {
    const codexHome = requireLegacyAgentSessionAccountHome(record.accountHome).path
    const live = sessions.get(record.sessionId)
    const connection = live?.connection
    if (
      connection &&
      !connection.closed &&
      live.codexHome &&
      normalizeRuntimePathForComparison(live.codexHome) ===
        normalizeRuntimePathForComparison(codexHome)
    ) {
      const observedAt = now()
      const { rawLimits, ...usage } = await readUsage((method, params, options) =>
        connection.request(method, params, options)
      )
      live.reportAccountRateLimits?.({ payload: rawLimits, observedAt })
      return { ...usage, live: true }
    }
    const invocation = readInvocation()
    if (!invocation) {
      throw new Error('Codex usage invocation is not configured')
    }
    return withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(codexHome), async () => {
      signal.throwIfAborted()
      return runCodexProviderAppServer(
        record,
        invocation,
        { timeoutMs: COLD_USAGE_TIMEOUT_MS, signal },
        async (rpc) => {
          const { rawLimits: _raw, ...usage } = await readUsage(rpc.request)
          return usage
        }
      )
    })
  }
}
