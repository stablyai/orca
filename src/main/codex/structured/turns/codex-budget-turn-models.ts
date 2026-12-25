import {
  MAX_CODEX_PENDING_DISPATCH_ECHOES,
  MAX_CODEX_RECORDED_TURN_ENDS
} from './codex-dispatch-receipt-correlation'

export class CodexBudgetTurnModels {
  private readonly models = new Map<string, string | null>()
  private readonly pending = new Map<string, string | null>()

  requested(clientMessageId: string, model: string | undefined): void {
    if (this.pending.has(clientMessageId)) {
      return
    }
    this.pending.set(clientMessageId, model ?? null)
    if (this.pending.size > MAX_CODEX_PENDING_DISPATCH_ECHOES) {
      const oldest = this.pending.keys().next().value
      if (oldest !== undefined) {
        this.pending.delete(oldest)
      }
    }
  }

  discardRequest(clientMessageId: string): void {
    this.pending.delete(clientMessageId)
  }

  bindRequest(clientMessageId: string, threadId: string, turnId: string): void {
    if (this.pending.has(clientMessageId)) {
      this.bind(threadId, turnId, this.pending.get(clientMessageId) ?? undefined)
      this.pending.delete(clientMessageId)
    }
  }

  bind(threadId: string, turnId: string, model: string | undefined): void {
    const key = JSON.stringify([threadId, turnId])
    if (this.models.has(key)) {
      return
    }
    this.models.set(key, model ?? null)
    if (this.models.size > MAX_CODEX_RECORDED_TURN_ENDS) {
      const oldest = this.models.keys().next().value
      if (oldest !== undefined) {
        this.models.delete(oldest)
      }
    }
  }

  model(threadId: string, turnId: string | null): string | undefined {
    return this.models.get(JSON.stringify([threadId, turnId])) ?? undefined
  }
}

export function bindCodexBudgetTurnModel(
  host: { budgetTurnModels?: CodexBudgetTurnModels },
  threadId: string,
  turnId: string | null,
  model: string | undefined
): void {
  if (turnId !== null) {
    host.budgetTurnModels ??= new CodexBudgetTurnModels()
    host.budgetTurnModels.bind(threadId, turnId, model)
  }
}
