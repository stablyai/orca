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
  private readonly background = new Map<
    string,
    { waiter: Waiter; done: Promise<ClaudeProfileSettingsResult> }
  >()

  /** Shares the account's unanswered background waiter, now needing a request from `seq` on. */
  addBackground(accountId: string, seq: number): Promise<ClaudeProfileSettingsResult> {
    const pending = this.background.get(accountId)
    if (pending) {
      pending.waiter.seq = seq
      return pending.done
    }
    const { promise, resolve } = Promise.withResolvers<ClaudeProfileSettingsResult>()
    const waiter: Waiter = {
      seq,
      resolve: (result) => {
        this.background.delete(accountId)
        resolve(result)
      }
    }
    this.background.set(accountId, { waiter, done: promise })
    this.push(accountId, waiter)
    return promise
  }

  add(accountId: string, seq: number): Promise<ClaudeProfileSettingsResult> {
    const { promise, resolve } = Promise.withResolvers<ClaudeProfileSettingsResult>()
    this.push(accountId, { seq, resolve })
    return promise
  }

  private push(accountId: string, waiter: Waiter): void {
    const list = this.byAccount.get(accountId) ?? []
    list.push(waiter)
    this.byAccount.set(accountId, list)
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

/** One pending join for full passes; a save during it adds its requests instead of a second join. */
export class ClaudeProfileSettingsPassJoin {
  private current: {
    waits: Set<Promise<ClaudeProfileSettingsResult>>
    pass: Promise<boolean>
  } | null = null

  /** Resolves false when any request it waited for was not synced. */
  join(requests: Promise<ClaudeProfileSettingsResult>[]): Promise<boolean> {
    const current = this.current
    if (current) {
      // Background waiters are shared, so the set holds at most one entry per account and save.
      requests.forEach((request) => current.waits.add(request))
      return current.pass
    }
    const waits = new Set(requests)
    const pass = (async () => {
      // Lets `current` be set first, even when there is nothing to wait for.
      await Promise.resolve()
      let ok = true
      // Also visits requests that later saves add while this loop waits.
      for (const wait of waits) {
        const result = await wait
        ok &&= result !== null && result.warnings.length === 0
      }
      // Detached in the step the loop ends, so a later save starts a new pass.
      this.current = null
      return ok
    })()
    this.current = { waits, pass }
    return pass
  }
}
