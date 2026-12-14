// Inspects an observed structured send and extracts only that exact turn's verdict and reply.

import { readAgentJournalTurnOutcome } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnFailureLine } from '../../../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionTurnReply } from '../../../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { structuredAgentSessionSendTurn } from '../../../../shared/structured-agent-session-send-turn'
import type { StructuredSendObservation } from '../../agent-session-wire/delivery/structured-agent-session-send-observation'

const MAX_DELEGATION_REPLY_CHARS = 4_000

export type GeminiLiveDelegationOutcome = {
  status: 'completed' | 'failed' | 'cancelled' | 'refused' | 'unavailable'
  summary: string
}

export type GeminiLiveDelegationInspection =
  | { kind: 'done'; outcome: GeminiLiveDelegationOutcome }
  | { kind: 'pending'; runningTurnId: string | null; blockedOn?: 'permission' | 'question' }

function boundSummary(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= MAX_DELEGATION_REPLY_CHARS) {
    return trimmed
  }
  return `${trimmed.slice(0, MAX_DELEGATION_REPLY_CHARS - 1).trimEnd()}…`
}

export async function inspectDelegatedTurn(
  observed: StructuredSendObservation,
  clientMessageId: string,
  fingerprint: string
): Promise<GeminiLiveDelegationInspection> {
  if (observed.card) {
    if (
      observed.card.state === 'returned' &&
      (observed.card.returnedRejection !== null || observed.card.returnedReason !== null)
    ) {
      return {
        kind: 'done',
        outcome: { status: 'refused', summary: 'The chat agent could not start the queued request.' }
      }
    }
    return { kind: 'pending', runningTurnId: null }
  }
  const placed = structuredAgentSessionSendTurn(observed.journal, {
    clientMessageId,
    fingerprint
  })
  switch (placed.kind) {
    case 'pending':
      return { kind: 'pending', runningTurnId: null }
    case 'unsent':
      return {
        kind: 'done',
        outcome: { status: 'cancelled', summary: 'The delegated request was removed before starting.' }
      }
    case 'edited':
      return {
        kind: 'done',
        outcome: { status: 'unavailable', summary: 'The delegated request was edited in the chat.' }
      }
    case 'refused':
      return {
        kind: 'done',
        outcome: {
          status: 'refused',
          summary: placed.rejection?.message || 'The chat agent refused the delegated request.'
        }
      }
    case 'none':
      return {
        kind: 'done',
        outcome: { status: 'unavailable', summary: 'The chat agent did not run the delegated request.' }
      }
    case 'shared':
    case 'turn':
      break
  }
  const sent = placed.kind === 'turn' ? placed : placed.turn
  if (!sent) {
    return {
      kind: 'done',
      outcome: { status: 'unavailable', summary: 'The delegated turn could not be isolated.' }
    }
  }
  const runningTurnId = sent.turn.state === 'running' ? sent.turn.turnId : null
  const outcome = readAgentJournalTurnOutcome(sent.turn)
  const asking =
    sent.turn.state === 'running' || outcome === 'success'
      ? await observed.asking(sent.itemId)
      : null
  if (asking) {
    return { kind: 'pending', runningTurnId, blockedOn: asking }
  }
  if (sent.turn.state === 'running') {
    return { kind: 'pending', runningTurnId }
  }
  if (placed.kind === 'shared') {
    return {
      kind: 'done',
      outcome: {
        status: outcome === 'cancellation' ? 'cancelled' : 'unavailable',
        summary: 'The delegated request was merged with another turn in the chat.'
      }
    }
  }
  if (outcome === 'cancellation') {
    return {
      kind: 'done',
      outcome: { status: 'cancelled', summary: 'The delegated task was cancelled in the chat.' }
    }
  }
  if (outcome === 'failure') {
    const errorLine = structuredAgentSessionTurnFailureLine(observed.journal.items, sent.itemId)
    return {
      kind: 'done',
      outcome: { status: 'failed', summary: boundSummary(errorLine || 'The delegated task failed.') }
    }
  }
  if (outcome === 'success') {
    const reply = structuredAgentSessionTurnReply(observed.journal.items, sent.itemId)
    const text =
      reply.prose.trim() || (reply.toolsRan ? 'Completed the requested changes.' : 'Done.')
    return { kind: 'done', outcome: { status: 'completed', summary: boundSummary(text) } }
  }
  return {
    kind: 'done',
    outcome: { status: 'unavailable', summary: 'The delegated turn ended without a final verdict.' }
  }
}
