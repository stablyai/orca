import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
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
  if (isLiveClaude(row) && row.mainAgent?.state === 'working' && row.turnStartedAt !== undefined) {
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
  originalEnd: number | undefined,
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
    (!opening && latest.stateStartedAt === stateStartedAt && latest.turnEndedAt === originalEnd) ||
    (latest.sessionBoundary && latest.hasEarlierTurns && latest.turnEndedAt === undefined) ||
    (latest.mainAgent?.state === 'working' &&
      latest.prompt === CONTINUE_PROMPT &&
      latest.turnStartedAt !== undefined)
  )
}

export function takeClaudeTerminalOnward(
  pending: PendingTerminalOnward,
  row: AgentStatusIpcPayload
) {
  if (
    row.prompt !== CONTINUE_PROMPT ||
    !pending.opening?.launchToken ||
    row.launchToken !== pending.opening.launchToken ||
    row.turnStartedAt !== pending.opening.turnStartedAt ||
    !pending.sessionId ||
    pending.opening.sessionId !== pending.sessionId ||
    row.providerSession?.id !== pending.sessionId
  ) {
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
