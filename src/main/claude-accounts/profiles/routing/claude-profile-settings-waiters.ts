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
    for (const accountId of this.launches.keys()) {
      this.settle(accountId, throughSeq, result)
    }
  }
}

type PassState = {
  pending: Map<string, number>
  sourceVersion: number
  ok: boolean
  done: PromiseWithResolvers<boolean>
}

/** One completion promise for all saves sharing the drain. */
export class ClaudeProfileSettingsPassJoin {
  private current: PassState | null = null

  get waiting(): number {
    return this.current?.pending.size ?? 0
  }

  join(accountIds: string[], seq: number, sourceVersion: number): Promise<boolean> {
    const current = (this.current ??= {
      pending: new Map(),
      sourceVersion,
      ok: true,
      done: Promise.withResolvers<boolean>()
    })
    current.sourceVersion = sourceVersion
    for (const id of accountIds) {
      current.pending.set(id, seq)
    }
    if (current.pending.size === 0) {
      queueMicrotask(() => this.finishIfDone(current))
    }
    return current.done.promise
  }

  settle(id: string, throughSeq: number, result: ClaudeProfileSettingsResult): void {
    const current = this.current
    const seq = current?.pending.get(id)
    if (!current || seq === undefined || seq > throughSeq) {
      return
    }
    current.pending.delete(id)
    current.ok &&=
      result !== null &&
      result.warnings.length === 0 &&
      result.surfaces['settings.json'] !== 'unknown'
    this.finishIfDone(current)
  }

  /** Drops the covered pass and its entire pending map even when only one account replied. */
  suspend(throughVersion = Infinity): boolean {
    const current = this.current
    if (!current || current.sourceVersion > throughVersion) {
      return false
    }
    this.current = null
    current.done.resolve(false)
    return true
  }

  private finishIfDone(current: PassState): void {
    if (current.pending.size > 0 || this.current !== current) {
      return
    }
    this.current = null
    current.done.resolve(current.ok)
  }
}
