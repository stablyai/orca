import * as z from 'zod'
import type {
  ClaudeRateLimitResetOutcome,
  UseClaudeResetGrantRequest
} from '../../../../src/shared/agent-usage/rate-limits/claude-reset-grants'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import type { AccountsSnapshot, ProviderRateLimits } from '../accounts-snapshot'
import {
  claudeResetGrantUse,
  type MobileClaudeResetGrantRpcSender
} from './claude-reset-grant-operations'
import { getCodexResetCreditSummary, type CodexResetCreditSummary } from './codex-reset-credit'
import { getAccountUsageReadings, getSystemDefaultProviderUsage } from './usage-selectors'

// Host waits on the 25s reset POST and then refetches Claude usage.
const CLAUDE_RESET_RPC_TIMEOUT_MS = 60_000

const AUTH_BLOCKED_FAILURES: ReadonlySet<string> = new Set([
  'missing-credentials',
  'missing-scope',
  'stale-token',
  'keychain-unavailable'
])

const ClaudeRateLimitResetOutcomeSchema = z.enum([
  'reset',
  'notLimited',
  'alreadyUsed',
  'cooldown',
  'ineligible',
  'notNext',
  'expired',
  'unavailable',
  'unconfirmed',
  'staleOffer',
  'authError',
  'rateLimited',
  'failed'
])

const ClaudeResetGrantReplySchema = z
  .object({
    outcome: ClaudeRateLimitResetOutcomeSchema
  })
  .passthrough()

export type ClaudeResetGrantSummary = CodexResetCreditSummary

export type PendingClaudeResetAttempt = {
  accountId: string | null
  grantId: string
  resetsLeft: number
  requestId: string
}

/** Reuse the same requestId while the account, grant, and remaining count stay unchanged so retries cannot double-spend. */
export function resolveClaudeResetAttempt(
  existing: PendingClaudeResetAttempt | null,
  next: { accountId: string | null; grantId: string; resetsLeft: number },
  createRequestId: () => string
): PendingClaudeResetAttempt {
  if (
    existing &&
    existing.accountId === next.accountId &&
    existing.grantId === next.grantId &&
    existing.resetsLeft === next.resetsLeft
  ) {
    return existing
  }
  return {
    accountId: next.accountId,
    grantId: next.grantId,
    resetsLeft: next.resetsLeft,
    requestId: createRequestId()
  }
}

export function getActiveClaudeHostAccountId(snapshot: AccountsSnapshot): string | null {
  return snapshot.claude.activeAccountIdsByRuntime?.host ?? snapshot.claude.activeAccountId
}

export function getActiveClaudeAccountUsage(snapshot: AccountsSnapshot): ProviderRateLimits | null {
  const target = snapshot.rateLimits.claudeTarget
  if (target.runtime === 'wsl') {
    return snapshot.rateLimits.claude
  }
  const activeAccountId = getActiveClaudeHostAccountId(snapshot)
  const readingFor = getAccountUsageReadings(snapshot, 'claude')
  const activeAccount =
    activeAccountId !== null
      ? (snapshot.claude.accounts.find((account) => account.id === activeAccountId) ?? null)
      : null
  return activeAccount
    ? readingFor(activeAccount)
    : getSystemDefaultProviderUsage(snapshot, 'claude', activeAccountId, readingFor).limits
}

export function isClaudeResetBlocked(limits: ProviderRateLimits | null): boolean {
  if (!limits || limits.status === 'fetching' || limits.status === 'unavailable') {
    return true
  }
  const failureKind = limits.usageMetadata?.failureKind
  return (
    limits.status === 'error' &&
    typeof failureKind === 'string' &&
    AUTH_BLOCKED_FAILURES.has(failureKind)
  )
}

export function getClaudeResetGrantSummary(
  limits: ProviderRateLimits | null,
  now: number,
  t: Translate
): ClaudeResetGrantSummary | null {
  return getCodexResetCreditSummary(limits, now, t)
}

export function decodeClaudeResetGrantResult(value: unknown): ClaudeRateLimitResetOutcome {
  const parsed = ClaudeResetGrantReplySchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(
      translate('components.codexResetCredit.invalidResponse', 'Invalid reset response from host')
    )
  }
  return parsed.data.outcome
}

export async function requestClaudeResetGrant(
  client: MobileClaudeResetGrantRpcSender,
  request: UseClaudeResetGrantRequest
): Promise<ClaudeRateLimitResetOutcome> {
  const response = await claudeResetGrantUse.request(client, request, {
    timeoutMs: CLAUDE_RESET_RPC_TIMEOUT_MS
  })
  return decodeClaudeResetGrantResult(claudeResetGrantUse.interpret(response))
}
