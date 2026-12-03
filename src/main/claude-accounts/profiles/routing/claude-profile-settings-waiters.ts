import type { ClaudeProfileReport } from '../claude-profile-report'

/** null: not synced, because the account is being removed, Orca is quitting, or the worker died. */
export type ClaudeProfileSettingsResult = ClaudeProfileReport | null

type Waiter = {
  /** The first request that can answer it: one sent after the caller asked. */
  seq: number
  done: PromiseWithResolvers<ClaudeProfileSettingsResult>
}

/** Callers waiting on an account's settings, each answerable only from a late enough request. */
export class ClaudeProfileSettingsWaiters {
  private readonly launches = new Map<string, Waiter[]>()
  private readonly background = new Map<string, Waiter>()

  /** Shares the account's unanswered background waiter, now needing a request from `seq` on. */
  addBackground(accountId: string, seq: number): Promise<ClaudeProfileSettingsResult> {
    const pending = this.background.get(accountId)
    if (pending) {
      pending.seq = seq
      return pending.done.promise
    }
    const done = Promise.withResolvers<ClaudeProfileSettingsResult>()
    this.background.set(accountId, { seq, done })
    return done.promise
  }

  add(accountId: string, seq: number): Promise<ClaudeProfileSettingsResult> {
    const list = this.launches.get(accountId) ?? []
    const latest = list.at(-1)
    if (latest?.seq === seq) {
      return latest.done.promise
    }
    const done = Promise.withResolvers<ClaudeProfileSettingsResult>()
    list.push({ seq, done })
    this.launches.set(accountId, list)
    return done.promise
  }

  /** Answers the account's callers whose request came at or before `throughSeq`. */
  settle(accountId: string, throughSeq: number, result: ClaudeProfileSettingsResult): void {
    const background = this.background.get(accountId)
    if (background && background.seq <= throughSeq) {
      this.background.delete(accountId)
      background.done.resolve(result)
    }
    const list = this.launches.get(accountId)
    if (!list) {
      return
    }
    const rest: Waiter[] = []
    for (const waiter of list) {
      if (waiter.seq <= throughSeq) {
        waiter.done.resolve(result)
      } else {
        rest.push(waiter)
      }
    }
    if (rest.length > 0) {
      this.launches.set(accountId, rest)
    } else {
      this.launches.delete(accountId)
    }
  }

  settleAll(throughSeq: number, result: ClaudeProfileSettingsResult): void {
    for (const accountId of this.background.keys()) {
      this.settle(accountId, throughSeq, result)
    }
    for (const accountId of this.launches.keys()) {
      this.settle(accountId, throughSeq, result)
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
        current.ok &&=
          result !== null &&
          result.warnings.length === 0 &&
          result.surfaces['settings.json'] !== 'unknown'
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
