import type { AgentSessionModPlacedRow } from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { readClaudeModPlacedRows } from './claude-mod-pane-frames'

const MAX_SEEN_MESSAGES = 2_000

/** Where in the conversation each placed row belongs: when the message it follows went by. */
export class ClaudeModPlacedRows {
  rows: AgentSessionModPlacedRow[] = []
  // When the message after each went by; null while it is the last.
  private readonly nextAt = new Map<string, number | null>()
  private last: string | null = null
  private readonly arrivals = new Map<string, number>()

  /** True for a push that replaced the rows. */
  observe(message: Record<string, unknown>, now = Date.now()): boolean {
    if (
      (message.type === 'assistant' || message.type === 'user') &&
      typeof message.uuid === 'string'
    ) {
      if (this.last !== null) {
        this.nextAt.set(this.last, now)
      }
      this.last = message.uuid
      this.nextAt.set(message.uuid, null)
      const oldest =
        this.nextAt.size > MAX_SEEN_MESSAGES ? this.nextAt.keys().next().value : undefined
      if (oldest !== undefined) {
        this.nextAt.delete(oldest)
      }
      return false
    }
    const rows = readClaudeModPlacedRows(message)
    if (!rows) {
      return false
    }
    for (const requestId of this.arrivals.keys()) {
      if (!rows.some((row) => row.requestId === requestId)) {
        this.arrivals.delete(requestId)
      }
    }
    this.rows = rows.map((row) => {
      const arrived = this.arrivals.get(row.requestId) ?? now
      this.arrivals.set(row.requestId, arrived)
      const next = row.afterUuid === null ? null : this.nextAt.get(row.afterUuid)
      // Late in the message's stretch: its own row is dated when Orca saved it, not when it came.
      const at = next === undefined ? null : next === null ? arrived : Math.min(arrived, next - 1)
      return { ...row, at }
    })
    return true
  }
}
