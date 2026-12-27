import { readRecord } from '../../app-server/codex-item-field-readers'
import { positiveCount } from '../../../claude/context-usage/claude-context-usage'
import { readCodexThreadTokenTotal } from '../background-work/codex-subagent-activity'

/** Tokens each usage frame adds. Totals span a thread's whole life, so a resumed one starts from its last request. */
export class CodexTokenSpend {
  private readonly totals = new Map<string, number>()

  observe(threadId: string, params: unknown, turnOpen: boolean): number {
    const total = readCodexThreadTokenTotal(params)?.totalTokens
    if (total === undefined) {
      return 0
    }
    const before = this.totals.get(threadId)
    this.totals.set(threadId, total)
    if (before !== undefined) {
      return Math.max(0, total - before)
    }
    // A resume repeats the thread's old usage before any turn runs.
    const last = readRecord(readRecord(readRecord(params).tokenUsage).last).totalTokens
    return turnOpen ? Math.min(total, positiveCount(last)) : 0
  }
}
