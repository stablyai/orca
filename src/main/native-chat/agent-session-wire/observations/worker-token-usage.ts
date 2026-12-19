import {
  contextTokensFromUsage,
  type AgentSessionTokenUsage
} from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'

type WorkerTokens = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
}

function valid(tokens: WorkerTokens): boolean {
  return (
    Object.values(tokens).every((n) => Number.isSafeInteger(n) && n >= 0) &&
    tokens.cachedInputTokens <= tokens.inputTokens
  )
}

function difference(a: WorkerTokens, b: WorkerTokens): WorkerTokens {
  return {
    inputTokens: a.inputTokens - b.inputTokens,
    cachedInputTokens: a.cachedInputTokens - b.cachedInputTokens,
    outputTokens: a.outputTokens - b.outputTokens
  }
}

/** A follow-up can reuse the same chat and thread, but always gets its own Dispatch. */
export class WorkerTokenUsage {
  private readonly total: WorkerTokens = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
  private previous?: WorkerTokens
  private readonly responses = new Map<string, WorkerTokens>()

  newStream(): void {
    this.previous = undefined
  }

  private add(tokens: WorkerTokens): void {
    this.total.inputTokens += tokens.inputTokens
    this.total.cachedInputTokens += tokens.cachedInputTokens
    this.total.outputTokens += tokens.outputTokens
  }

  observeCumulative(total: WorkerTokens, last: WorkerTokens): void {
    if (
      !valid(total) ||
      !valid(last) ||
      last.inputTokens + last.outputTokens === 0 ||
      !valid(difference(total, last))
    ) {
      return
    }
    // The first total can include the entire previous Task. Only the newest request is ours.
    const delta = this.previous ? difference(total, this.previous) : last
    if (valid(delta)) {
      this.add(delta)
      this.previous = total
    }
  }

  observeResponse(id: string | null, usage: AgentSessionTokenUsage): void {
    const tokens = {
      inputTokens: contextTokensFromUsage(usage),
      cachedInputTokens: usage.cacheReadInputTokens,
      outputTokens: usage.outputTokens
    }
    if (!id || !valid(tokens)) {
      return
    }
    // Multiple blocks can report the same response, including a later output count.
    const previous = this.responses.get(id)
    const delta = previous ? difference(tokens, previous) : tokens
    if (valid(delta)) {
      this.add(delta)
      this.responses.set(id, tokens)
    }
  }

  snapshot() {
    const totalTokens = this.total.inputTokens + this.total.outputTokens
    return totalTokens > 0 && Number.isSafeInteger(totalTokens)
      ? { ...this.total, totalTokens }
      : undefined
  }
}

export type WorkerTokenBinding = { current?: WorkerTokenUsage }
