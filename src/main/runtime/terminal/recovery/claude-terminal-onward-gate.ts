import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { CLAUDE_ACCOUNT_ON_HOLD_ERROR } from '#shared/program-status/claude-refused-report'
import { classifyClaudeTerminalAuthFailure } from '../../../claude/structured/journal/claude-auth-error-classification'
import type { PendingDeliveries, PendingTerminalOnward } from './terminal-outcome-tracking'

const isLiveClaude = (r: AgentStatusIpcPayload | null): r is AgentStatusIpcPayload =>
  r?.agentType === 'claude' &&
  !r.structuredHost &&
  !r.providerSessionOnly &&
  !r.isReplay &&
  !r.restoredUnconfirmed

export function liveClaudeOpening(
  row: AgentStatusIpcPayload
): row is AgentStatusIpcPayload & { turnStartedAt: number } {
  return (
    isLiveClaude(row) &&
    row.observation?.origin === 'hook' &&
    row.mainAgent?.state === 'working' &&
    row.turnStartedAt !== undefined
  )
}

export function isPendingClaudeResume(pending: PendingTerminalOnward, row: AgentStatusIpcPayload) {
  return (
    pending.provider === 'claude' &&
    !pending.opening &&
    isLiveClaude(row) &&
    row.observation?.origin === 'hook' &&
    row.sessionBoundary &&
    row.hasEarlierTurns &&
    row.turnEndedAt === undefined &&
    row.providerSession?.id === pending.sessionId &&
    // A tokenless SessionStart cannot bind a turn.
    (row.launchToken === undefined || row.launchToken === pending.launchToken)
  )
}

export function matchesClaudeOpening(pending: PendingTerminalOnward, row: AgentStatusIpcPayload) {
  return Boolean(
    isLiveClaude(row) &&
    pending.launchToken &&
    pending.sessionId &&
    pending.opening?.launchToken === pending.launchToken &&
    pending.opening.sessionId === pending.sessionId &&
    row.launchToken === pending.launchToken &&
    row.providerSession?.id === pending.sessionId &&
    row.turnStartedAt === pending.opening.turnStartedAt &&
    row.prompt === CONTINUE_PROMPT
  )
}

export function takeClaudeTerminalOnward(
  pending: PendingTerminalOnward,
  row: AgentStatusIpcPayload
) {
  if (!pending.accepted || pending.superseded || !pending.opening) {
    return null
  }
  const failure =
    row.mainAgent?.outcome !== 'failure'
      ? undefined
      : (row.mainAgent.failure ??
        (row.claudeUntypedHold ? { error: CLAUDE_ACCOUNT_ON_HOLD_ERROR } : undefined))
  const auth = classifyClaudeTerminalAuthFailure(failure)
  if (auth === 'signedOut' || auth === 'noSubscription') {
    const signedOutAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
    const limitedAccountId = pending.originalCut.refused?.[0]?.id
    return {
      ...pending,
      signedOutAt,
      ...(auth === 'noSubscription' && {
        noSubscription: {
          ...(limitedAccountId && { limitedAccountId }),
          ...(failure?.error === CLAUDE_ACCOUNT_ON_HOLD_ERROR && { hold: true as const })
        }
      })
    }
  }
  return auth ? ({ refused: auth, hop: pending.hop } as const) : null
}

export function pendingClaudeStop(
  map: PendingDeliveries,
  paneKey: string,
  row: AgentStatusIpcPayload | null | undefined,
  deps: Pick<TerminalUsageLimitDeps, 'phaseOf'>
) {
  if (
    !row ||
    !isLiveClaude(row) ||
    !row.launchToken ||
    row.observation?.origin !== 'hook' ||
    row.observation.kind !== 'transition' ||
    row.turnEndedAt === undefined
  ) {
    return
  }
  const key = paneIdentityKey(paneKey)
  const pending = map.getClaude(key)
  if (pending?.opening && matchesClaudeOpening(pending, row) && deps.phaseOf(paneKey) === 'done') {
    return { key, pending }
  }
  return undefined
}
