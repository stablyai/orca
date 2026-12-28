import {
  isAgentTurnOutcome,
  type AgentTurnOutcome
} from '../../../agent-status/lifecycle/agent-turn-outcome'

export type AgentSessionLastTurn = {
  state: 'open' | 'settled'
  outcome?: AgentTurnOutcome
  /** Settled quota failure only. Null means the reset time is unknown. */
  usageLimitResetsAt?: number | null
  at: number
  prompt?: string
  reply?: string
}

export const AGENT_SESSION_TURN_PREVIEW_CHARS = 280

/** Optional metadata must never make the conversation itself unreadable. */
export function readAgentSessionLastTurn(value: unknown): AgentSessionLastTurn | undefined {
  if (!isAgentSessionLastTurn(value)) {
    return undefined
  }
  const reset = value.usageLimitResetsAt
  if (
    reset === undefined ||
    (value.state === 'settled' &&
      value.outcome === 'failure' &&
      (reset === null || (typeof reset === 'number' && reset > 0 && reset <= 8.64e15)))
  ) {
    return value
  }
  const { usageLimitResetsAt: _invalid, ...turn } = value
  return turn
}

function isAgentSessionLastTurn(value: unknown): value is AgentSessionLastTurn {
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
