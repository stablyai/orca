import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { classifyClaudeTerminalAuthFailure } from '../../../claude/structured/journal/claude-auth-error-classification'
import type { PendingTerminalOnward } from './terminal-usage-limit-onward'
import type { TerminalOutcomeEntry } from './terminal-outcome-tracking'

const isLiveClaude = (r: AgentStatusIpcPayload | null): r is AgentStatusIpcPayload =>
  r?.agentType === 'claude' &&
  !r.structuredHost &&
  !r.providerSessionOnly &&
  !r.isReplay &&
  !r.restoredUnconfirmed

export function liveClaudeOpening(row: AgentStatusIpcPayload | null) {
  if (
    isLiveClaude(row) &&
    row.observation?.origin === 'hook' &&
    row.mainAgent?.state === 'working' &&
    row.turnStartedAt !== undefined
  ) {
    return {
      turnStartedAt: row.turnStartedAt,
      launchToken: row.launchToken,
      sessionId: row.providerSession?.id
    }
  }
  return undefined
}

export function canRememberClaudeTerminalOnward(
  latest: AgentStatusIpcPayload | null,
  { stateStartedAt, opening }: TerminalOutcomeEntry,
  original: AgentStatusIpcPayload,
  sessionId: string | undefined
): boolean {
  if (
    !sessionId ||
    (opening &&
      (latest?.turnStartedAt !== opening.turnStartedAt ||
        latest.launchToken !== opening.launchToken))
  ) {
    return false
  }
  if (!latest) {
    return true
  }
  if (!isLiveClaude(latest) || latest.providerSession?.id !== sessionId) {
    return false
  }
  return Boolean(
    (!opening &&
      latest.observation?.origin !== 'launch' &&
      latest.stateStartedAt === stateStartedAt &&
      latest.turnEndedAt === original.turnEndedAt) ||
    (!opening &&
      latest.observation?.origin === 'launch' &&
      latest.receivedAt === original.receivedAt &&
      latest.mainAgent?.outcome === 'failure' &&
      original.mainAgent?.outcome === 'failure' &&
      latest.mainAgent.stateStartedAt === original.mainAgent.stateStartedAt &&
      latest.mainAgent.failure?.error === original.mainAgent.failure?.error) ||
    (latest.sessionBoundary && latest.hasEarlierTurns && latest.turnEndedAt === undefined) ||
    (latest.mainAgent?.state === 'working' &&
      latest.prompt === CONTINUE_PROMPT &&
      latest.turnStartedAt !== undefined)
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
    // Reopening a retired worker pane strips the token from SessionStart. It cannot bind a turn.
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
  if (!pending.opening) {
    return null
  }
  const auth = classifyClaudeTerminalAuthFailure(
    row.mainAgent?.outcome === 'failure' ? row.mainAgent.failure : undefined
  )
  return auth === 'signedOut'
    ? { ...pending, signedOutAt: row.mainAgent?.stateStartedAt ?? row.stateStartedAt }
    : auth
      ? ({ refused: auth, hop: pending.hop } as const)
      : null
}
