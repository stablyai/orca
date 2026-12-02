import type { ClaudeProfileReport } from '../claude-profile-report'

/** null: not synced, because the account is being removed, Orca is quitting, or the worker died. */
export type ClaudeProfileSettingsResult = ClaudeProfileReport | null

type Waiter = {
  /** The first request that can answer it: one sent after the caller asked. */
  seq: number
  resolve: (result: ClaudeProfileSettingsResult) => void
}

/** Callers waiting on an account's settings, each answerable only from a late enough request. */
export class ClaudeProfileSettingsWaiters {
  private readonly byAccount = new Map<string, Waiter[]>()

  add(accountId: string, seq: number): Promise<ClaudeProfileSettingsResult> {
    const { promise, resolve } = Promise.withResolvers<ClaudeProfileSettingsResult>()
    const list = this.byAccount.get(accountId) ?? []
    list.push({ seq, resolve })
    this.byAccount.set(accountId, list)
    return promise
  }

  /** Answers the account's callers whose request came at or before `throughSeq`. */
  settle(accountId: string, throughSeq: number, result: ClaudeProfileSettingsResult): void {
    const list = this.byAccount.get(accountId)
    if (!list) {
      return
    }
    const rest: Waiter[] = []
    for (const waiter of list) {
      if (waiter.seq <= throughSeq) {
        waiter.resolve(result)
      } else {
        rest.push(waiter)
      }
    }
    if (rest.length > 0) {
      this.byAccount.set(accountId, rest)
    } else {
      this.byAccount.delete(accountId)
    }
  }

  settleAll(throughSeq: number, result: ClaudeProfileSettingsResult): void {
    for (const accountId of this.byAccount.keys()) {
      this.settle(accountId, throughSeq, result)
    }
  }
}
