import type { AgentTokenSpend } from '#shared/agent-session/agent-token-spend'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { positiveCount } from '../../../claude/context-usage/claude-context-usage'
import { readCodexThreadTokenTotal } from '../background-work/codex-subagent-activity'

/** Tokens each usage frame adds. Totals span a thread's whole life, so a resumed one starts from its last request. */
export class CodexTokenSpend {
  private readonly totals = new Map<string, number>()

  observe(threadId: string, params: unknown, turnOpen: boolean): AgentTokenSpend | null {
    const total = readCodexThreadTokenTotal(params)?.totalTokens
    if (total === undefined) {
      return null
    }
    const before = this.totals.get(threadId)
    this.totals.set(threadId, total)
    // A resume repeats the thread's old usage before any turn runs.
    const last = readRecord(readRecord(readRecord(params).tokenUsage).last).totalTokens
    const tokens =
      before !== undefined ? total - before : turnOpen ? Math.min(total, positiveCount(last)) : 0
    // A thread's total only grows, so it also places the frame.
    return tokens > 0 ? { tokens, from: { stream: threadId, position: total } } : null
  }
}
