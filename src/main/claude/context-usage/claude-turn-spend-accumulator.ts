import {
  sumAgentSessionTokenUsages,
  type AgentSessionContextUsage,
  type AgentSessionContextWindow,
  type AgentSessionTokenUsage
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'

/** Tracks per-turn billed token spend across distinct root Claude API responses. */
export class ClaudeTurnSpendAccumulator {
  private turnId: string | null = null
  private readonly byKey = new Map<string, AgentSessionTokenUsage>()
  private anonSeq = 0

  record(
    turnId: string | null,
    responseId: string | null,
    usage: AgentSessionTokenUsage
  ): AgentSessionTokenUsage {
    if (this.turnId !== turnId) {
      this.turnId = turnId
      this.byKey.clear()
      this.anonSeq = 0
    }
    const key = responseId ?? `anon:${++this.anonSeq}`
    this.byKey.set(key, usage)
    return sumAgentSessionTokenUsages(this.byKey.values())
  }

  responseUsage(
    usage: AgentSessionTokenUsage,
    turnSpend: AgentSessionTokenUsage,
    capturedAt: number,
    window?: AgentSessionContextWindow
  ): AgentSessionContextUsage {
    return {
      used: { kind: 'estimate', usage, capturedAt },
      turnSpend,
      turnSpendCapturedAt: capturedAt,
      ...(window ? { window } : {})
    }
  }

  take(
    turnId: string | null,
    authoritative: AgentSessionTokenUsage | null
  ): AgentSessionTokenUsage | null {
    const accumulated =
      turnId !== null && this.turnId === turnId && this.byKey.size > 0
        ? sumAgentSessionTokenUsages(this.byKey.values())
        : null
    this.turnId = null
    this.byKey.clear()
    this.anonSeq = 0
    return authoritative ?? accumulated
  }

  mergeSettleFacts(
    turnId: string | null,
    facts: AgentSessionContextUsage | undefined,
    authoritative: AgentSessionTokenUsage | null,
    capturedAt: number
  ): AgentSessionContextUsage | undefined {
    const turnSpend = this.take(turnId, authoritative)
    return facts || turnSpend
      ? { ...facts, ...(turnSpend ? { turnSpend, turnSpendCapturedAt: capturedAt } : {}) }
      : undefined
  }
}
