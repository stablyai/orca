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

  /** `keep`: accounts left waiting because they were requeued for a later read. */
  settleAll(
    throughSeq: number,
    result: ClaudeProfileSettingsResult,
    keep: (accountId: string) => boolean = () => false
  ): void {
    for (const accountId of this.byAccount.keys()) {
      if (!keep(accountId)) {
        this.settle(accountId, throughSeq, result)
      }
    }
  }
}

type PassState = {
  /** Only requests still pending: at most one background waiter per account. */
  waits: Set<Promise<ClaudeProfileSettingsResult>>
  ok: boolean
  done: PromiseWithResolvers<boolean>
}

/** One pending join for full passes; a save during it adds its requests instead of a second join. */
export class ClaudeProfileSettingsPassJoin {
  private current: PassState | null = null

  /** Requests the pending pass still waits for; each is let go as soon as it settles. */
  get waiting(): number {
    return this.current?.waits.size ?? 0
  }

  /** Resolves false when any request it waited for was not synced. */
  join(requests: Promise<ClaudeProfileSettingsResult>[]): Promise<boolean> {
    const current = this.current ?? this.begin()
    for (const request of requests) {
      if (current.waits.has(request)) {
        continue
      }
      current.waits.add(request)
      const settle = (result: ClaudeProfileSettingsResult): void => {
        current.ok &&= result !== null && result.warnings.length === 0
        current.waits.delete(request)
        this.finishIfDone(current)
      }
      void request.then(settle, () => settle(null))
    }
    // A pass with nothing to wait for ends once this caller holds its promise.
    queueMicrotask(() => this.finishIfDone(current))
    return current.done.promise
  }

  private begin(): PassState {
    this.current = { waits: new Set(), ok: true, done: Promise.withResolvers() }
    return this.current
  }

  /** Detached in the step its last request settles, so a later save starts a new pass. */
  private finishIfDone(current: PassState): void {
    if (current.waits.size > 0 || this.current !== current) {
      return
    }
    this.current = null
    current.done.resolve(current.ok)
  }
}
