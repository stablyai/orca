import { paneIdentityKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  classifyClaudeTerminalAuthFailure,
  type ClaudeTerminalAuthRefusalReason
} from '../../../claude/structured/journal/claude-auth-error-classification'
import { trackAutomaticAccountSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import type { ActiveTerminalOnward, PendingTerminalOnward } from './terminal-usage-limit-onward'

export type TerminalOnwardTakeResult =
  | ActiveTerminalOnward
  | { refused: true; provider: 'claude'; hop: number; reason: ClaudeTerminalAuthRefusalReason }
  | null

export type RememberOnwardRowState = {
  latest: AgentStatusIpcPayload | null
  startStamp: number
  originalId: string
  hop?: number
  firstTurnAt?: number
  originalEnd?: number
}

const isLiveClaude = (r: AgentStatusIpcPayload | null): r is AgentStatusIpcPayload =>
  r?.agentType === 'claude' &&
  !r.structuredHost &&
  !r.providerSessionOnly &&
  !r.isReplay &&
  !r.restoredUnconfirmed

export const liveClaudeLeadTurnStartedAt = (r: AgentStatusIpcPayload | null): number | undefined =>
  isLiveClaude(r) && r.mainAgent?.state === 'working' ? r.turnStartedAt : undefined

export function noteClaudeWorkingTurnStart(
  change: { kind: string; to?: string; paneKey: string },
  pendingMap: Map<string, PendingTerminalOnward>,
  previousStop: { resolvedAccount?: true; firstTurnAt?: number } | undefined,
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
): AgentStatusIpcPayload | null {
  const pending = pendingMap.size ? pendingMap.get(paneIdentityKey(change.paneKey)) : undefined
  if (!previousStop && !pending) {
    return null
  }
  const row = readHookRow(change.paneKey)
  const turnAt =
    change.kind === 'moved' && change.to === 'working'
      ? liveClaudeLeadTurnStartedAt(row)
      : undefined
  if (turnAt !== undefined) {
    if (pending?.provider === 'claude' && pending.turnStartedAt === undefined) {
      pending.turnStartedAt = turnAt
    }
    if (previousStop?.resolvedAccount) {
      previousStop.firstTurnAt ??= turnAt
    }
  }
  return row
}

export function canRememberClaudeTerminalOnward(
  { latest, startStamp, originalEnd, firstTurnAt }: RememberOnwardRowState,
  sessionId: string | undefined
): boolean {
  if (firstTurnAt !== undefined && latest?.turnStartedAt !== firstTurnAt) {
    return false
  }
  if (
    !latest ||
    (firstTurnAt === undefined &&
      latest.stateStartedAt === startStamp &&
      latest.turnEndedAt === originalEnd)
  ) {
    return true
  }
  return Boolean(
    isLiveClaude(latest) &&
    sessionId &&
    latest.providerSession?.id === sessionId &&
    ((latest.sessionBoundary && latest.hasEarlierTurns && latest.turnEndedAt === undefined) ||
      (latest.mainAgent?.state === 'working' &&
        latest.prompt === CONTINUE_PROMPT &&
        latest.turnStartedAt !== undefined))
  )
}

export function takeClaudeTerminalOnward(
  pending: PendingTerminalOnward,
  row: AgentStatusIpcPayload
): TerminalOnwardTakeResult {
  if (
    row.prompt !== CONTINUE_PROMPT ||
    row.turnStartedAt === undefined ||
    row.turnStartedAt !== pending.turnStartedAt ||
    !pending.sessionId ||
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
      ? { refused: true, provider: 'claude', hop: pending.hop, reason: auth }
      : null
}

export function consumeTerminalOnwardResult(
  taken: TerminalOnwardTakeResult
): ActiveTerminalOnward | 'refused' | null {
  if (taken && 'refused' in taken) {
    trackAutomaticAccountSwitchContinued({
      provider: taken.provider,
      surface: 'terminal',
      hop: taken.hop,
      result: 'failed_other',
      reason: taken.reason
    })
    return 'refused'
  }
  return taken
}
