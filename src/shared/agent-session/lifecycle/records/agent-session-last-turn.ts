import {
  isAgentTurnOutcome,
  type AgentTurnOutcome
} from '../../../agent-status/lifecycle/agent-turn-outcome'

import type { AgentSessionRecord } from '../agent-session-record'

export type AgentSessionLastTurn = {
  state: 'open' | 'settled'
  outcome?: AgentTurnOutcome
  at: number
  prompt?: string
  reply?: string
}

export function withAgentSessionLastTurn(
  record: AgentSessionRecord,
  lastTurn: AgentSessionLastTurn | undefined,
  latestMessageAt: number | null | undefined
): AgentSessionRecord {
  if (record.lastTurn === lastTurn && record.latestMessageAt === latestMessageAt) {
    return record
  }
  const { lastTurn: _previous, latestMessageAt: _previousMessageAt, ...rest } = record
  return {
    ...rest,
    ...(lastTurn ? { lastTurn } : {}),
    ...(latestMessageAt !== undefined ? { latestMessageAt } : {})
  }
}

export const AGENT_SESSION_TURN_PREVIEW_CHARS = 280

/** Optional metadata must never make the conversation itself unreadable. */
export function isAgentSessionLastTurn(value: unknown): value is AgentSessionLastTurn {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  return (
    'state' in value &&
    (value.state === 'open' || value.state === 'settled') &&
    'at' in value &&
    typeof value.at === 'number' &&
    Number.isSafeInteger(value.at) &&
    value.at >= 0 &&
    (!('outcome' in value) || value.outcome === undefined || isAgentTurnOutcome(value.outcome)) &&
    (!('prompt' in value) || isPreview(value.prompt)) &&
    (!('reply' in value) || isPreview(value.reply))
  )
}

function isPreview(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && value.length <= AGENT_SESSION_TURN_PREVIEW_CHARS)
  )
}
