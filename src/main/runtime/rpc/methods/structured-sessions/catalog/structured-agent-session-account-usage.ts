import {
  supportsSessionAccountUsage,
  type AgentSessionAccountUsage
} from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import type { AgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { requireLegacyAgentSessionAccountHome } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { RateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { buildCodexResetCreditExpectedScope } from '../../../../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import { getManagedAccountDisplayName } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { getSystemCodexHomePath } from '../../../../../codex/configuration/homes/codex-home-paths'
import { getSelectedCodexAccountIdForTarget } from '../../../../../codex-accounts/account-management/runtime-selection'
import {
  isCodexMethodNotFoundError,
  isCodexAppServerUnsupportedError
} from '../../../../../codex/app-server/codex-app-server-session'
import { CodexUsageApiKeyAuthError } from '../../../../../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import { chatPoolUsageHome } from '../../../../../providers/accounts/chat-account-pool'
import { readClaudeAccountUsage } from './claude-session-account-usage'
import { readAntigravityAccountUsage } from './antigravity-session-account-usage'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'

export function sessionAccountUsageOffer(
  record: AgentSessionRecord,
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'codexManagedAccounts'
      | 'activeCodexManagedAccountId'
      | 'activeCodexManagedAccountIdsByRuntime'
      | 'managedAccountDisplayNames'
    >
  >,
  state: RateLimitState | undefined
) {
  const home = normalizeRuntimePathForComparison(
    requireLegacyAgentSessionAccountHome(record.accountHome).path
  )
  // Usage is offered only for native-local chats, so the chat always runs on the host runtime.
  const target = { runtime: 'host' as const, wslDistro: null }
  const account = (settings.codexManagedAccounts ?? []).find(
    (candidate) =>
      (candidate.managedHomeRuntime ?? 'host') === 'host' &&
      normalizeRuntimePathForComparison(candidate.managedHomePath) === home
  )
  const matches =
    account &&
    state &&
    state.codexTarget.runtime === target.runtime &&
    state.codexTarget.wslDistro === target.wslDistro &&
    getSelectedCodexAccountIdForTarget(
      { ...settings, activeCodexManagedAccountId: settings.activeCodexManagedAccountId ?? null },
      target
    ) === account.id
  const scope = matches
    ? buildCodexResetCreditExpectedScope({ target, account, limits: state.codex })
    : null
  const credits = scope ? state?.codex?.rateLimitResetCredits : undefined
  const displayName = account
    ? getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'codex', account.id)
    : undefined
  return {
    account: account
      ? { kind: 'managed' as const, email: account.email, ...(displayName ? { displayName } : {}) }
      : home === normalizeRuntimePathForComparison(getSystemCodexHomePath())
        ? { kind: 'system' as const }
        : null,
    ...(scope && credits
      ? {
          reset: {
            available: credits.availableCount,
            expiresAt: credits.nextExpiresAt,
            expectedScope: scope
          }
        }
      : {})
  }
}

type Request = {
  host: Awaited<ReturnType<typeof requireInstalledStructuredHost>>
  record: AgentSessionRecord
  runtime: RpcContext['runtime']
}
export type SessionAccountUsageReader = (
  request: Request & { signal: AbortSignal }
) => Promise<AgentSessionAccountUsage>

const readCodexAccountUsage: SessionAccountUsageReader = async ({
  host,
  record: saved,
  runtime,
  signal
}) => {
  // The account the chat's next turn runs on, which a switch moves it to.
  const identify = host.deps.usageLimitAutoContinue?.chatPoolIdentity?.(saved)
  const launchHome = async () => host.deps.launchAccountHome?.(saved)
  const pooledHome = identify
    ? await chatPoolUsageHome(
        runtime.requireStore().getSettings(),
        saved,
        identify,
        launchHome
      ).catch(() => null)
    : null
  const accountHome = identify ? pooledHome?.home : await launchHome().catch(() => null)
  if (identify && !accountHome) {
    return { status: 'failed' }
  }
  const record = accountHome ? { ...saved, accountHome } : saved
  try {
    // Capture the adapter read now; usage never enters the conversation's mutation queue.
    const read = host.deps.agents
      .registration(record.provider)
      ?.adapter.readAccountUsage?.(record, signal)
    if (!read) {
      return { status: 'failed' }
    }
    const result = await read
    const offer = sessionAccountUsageOffer(
      record,
      runtime.requireStore().getSettings(),
      await runtime.getUsageRateLimits()?.getState()
    )
    return {
      status: 'ok',
      ...offer,
      account: offer.account ?? {
        kind: 'shared',
        ...(result.live && result.account?.email ? { email: result.account.email } : {})
      },
      rateLimits: result.rateLimits
    }
  } catch (error) {
    if (isCodexMethodNotFoundError(error) || isCodexAppServerUnsupportedError(error)) {
      return { status: 'unsupported', reason: 'codexVersion' }
    }
    if (error instanceof CodexUsageApiKeyAuthError) {
      return { status: 'unsupported', reason: 'apiKeyAuth' }
    }
    return { status: 'failed' }
  }
}
const READERS: Partial<Record<string, SessionAccountUsageReader>> = {
  codex: readCodexAccountUsage,
  claude: readClaudeAccountUsage,
  antigravity: readAntigravityAccountUsage
}

export async function readSessionAccountUsage(request: Request): Promise<AgentSessionAccountUsage> {
  const reader = READERS[request.record.provider]
  if (!reader) {
    return { status: 'failed' }
  }
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader({ ...request, signal: abort.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort()
          reject(new Error('Account usage timed out'))
        }, 40_000)
      })
    ])
  } catch {
    return { status: 'failed' }
  } finally {
    clearTimeout(timer)
  }
}

export const STRUCTURED_AGENT_SESSION_ACCOUNT_USAGE_METHODS = [
  defineMethod({
    name: 'agentSession.accountUsage',
    permission: 'workspace',
    share: 'not-shared',
    params: OptionsParams,
    handler: async ({ sessionId }, ctx): Promise<AgentSessionAccountUsage> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const saved = host.deps.store.getRecord(sessionId)
      if (!saved || !supportsSessionAccountUsage(saved)) {
        return { status: 'failed' }
      }
      return readSessionAccountUsage({ record: saved, host, runtime: ctx.runtime })
    }
  })
]
