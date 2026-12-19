import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'

function positiveCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

// Codex reports once per model request. Thread totals only check continuity and duplicates.
export class CodexTurnOutput {
  private turnId: string | null = null
  private total?: number
  private tokens = 0
  private pending = false

  reset(turnId: string | null = null): void {
    this.turnId = turnId
    this.total = undefined
    this.tokens = 0
    this.pending = false
  }

  observe(method: string, params: unknown): void {
    if (method === 'turn/started') {
      this.reset(readCodexTurnId(params))
      return
    }
    if (!this.turnId) {
      return
    }
    if (method === 'item/agentMessage/delta' || method === 'item/completed') {
      if (readCodexTurnId(params) === this.turnId) {
        this.pending = true
      }
      return
    }
    if (method !== 'thread/tokenUsage/updated') {
      return
    }
    const id = readCodexTurnId(params)
    if (!id) {
      return this.reset()
    }
    if (id !== this.turnId) {
      return
    }
    const usage = readRecord(readRecord(params).tokenUsage)
    const total = positiveCount(readRecord(usage.total).outputTokens)
    const last = positiveCount(readRecord(usage.last).outputTokens)
    if (!total || !last || total < last) {
      return this.reset()
    }
    if (total === this.total) {
      return
    }
    if (this.total !== undefined && total - this.total !== last) {
      return this.reset()
    }
    this.tokens += last
    this.total = total
    this.pending = false
  }

  read(turnId: string): number | undefined {
    return this.turnId === turnId && !this.pending && this.tokens > 0 ? this.tokens : undefined
  }
}
