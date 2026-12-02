import type { JournalSqlOwner } from './journal-sql-owner'

const DEFERRED_INDEX = { kind: 'deferred-index' } as const

/** One-time idle background pass building additive `journal_items` indexes one at a time. */
export class JournalDeferredIndexPass {
  private done = false

  async tick(
    isIdle: boolean,
    aborted: boolean,
    maintain: JournalSqlOwner['maintain']
  ): Promise<void> {
    if (this.done || !isIdle || aborted) {
      return
    }
    const result = await maintain(DEFERRED_INDEX)
    if (result && typeof result === 'object' && 'more' in result && !result.more) {
      this.done = true
    }
  }
}
