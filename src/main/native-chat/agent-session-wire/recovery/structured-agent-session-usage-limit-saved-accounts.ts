// Where one home holds several saved accounts (agy's), a limited chat moves when the selected saved
// account is another than the one its cut hit. Each account's last known reset is kept, so moving
// to an account still out of quota waits for that account instead of releasing at once.

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** A move to another saved account in the same home; `limitedUntil` when that account is still out. */
export type UsageLimitSavedAccountMove = { account: string; limitedUntil?: number }

export type BlockedSavedAccount = {
  provider: AgentSessionRecord['provider']
  accountId: string
}

export class UsageLimitSavedAccountResets {
  private readonly resets = new Map<string, number>()
  private readonly blockedBySession = new Map<string, BlockedSavedAccount & { cut: string }>()

  /** The cut on `hit` resets at `resetsAt`; a later reset for the same account wins. */
  note(provider: string, hit: string | undefined, resetsAt: number | undefined): void {
    if (hit === undefined || resetsAt === undefined || !Number.isFinite(resetsAt)) {
      return
    }
    const key = JSON.stringify([provider, hit])
    this.resets.set(key, Math.max(this.resets.get(key) ?? resetsAt, resetsAt))
  }

  /** The move a chat makes now, or null when its launch would run on the account its cut hit. */
  move(
    provider: string,
    hit: string | undefined,
    selected: string | undefined,
    now: number
  ): UsageLimitSavedAccountMove | null {
    if (hit === undefined || selected === undefined || hit === selected) {
      return null
    }
    const until = this.resets.get(JSON.stringify([provider, selected]))
    return until !== undefined && until > now
      ? { account: selected, limitedUntil: until }
      : { account: selected }
  }

  /** Saved accounts recorded as still out of quota for `provider` at `now`. */
  limitedAccountIds(provider: string, now: number): Set<string> {
    const limited = new Set<string>()
    for (const [key, until] of this.resets) {
      if (until <= now) {
        continue
      }
      const parsed: unknown = JSON.parse(key)
      if (Array.isArray(parsed) && parsed[0] === provider && typeof parsed[1] === 'string') {
        limited.add(parsed[1])
      }
    }
    return limited
  }

  noteBlocked(sessionId: string, cut: string, blocked: BlockedSavedAccount | null): void {
    if (blocked) {
      this.blockedBySession.set(sessionId, { cut, ...blocked })
    } else {
      this.blockedBySession.delete(sessionId)
    }
  }

  blocked(sessionId: string, cut: string): BlockedSavedAccount | null {
    const entry = this.blockedBySession.get(sessionId)
    return entry && entry.cut === cut
      ? { provider: entry.provider, accountId: entry.accountId }
      : null
  }

  retain(shown: ReadonlySet<string>): void {
    for (const id of this.blockedBySession.keys()) {
      if (!shown.has(id)) {
        this.blockedBySession.delete(id)
      }
    }
  }

  /** Resolves whether a host cut moved to another saved account, was held back by open work, or
   *  remains blocked on the selected saved account (making it eligible for auto-switch). */
  async resolveHostMove<THome>(args: {
    provider: AgentSessionRecord['provider']
    home: THome
    hitHome: THome | null | undefined
    movedHome: THome | null
    hitAccount: string | undefined
    selectedAccount: string | undefined
    now: number
    hasOpenWork: () => Promise<boolean>
  }): Promise<{
    home: THome
    movedTo: THome | null
    savedMove: UsageLimitSavedAccountMove | null
    blocked: BlockedSavedAccount | null
  }> {
    let { home, movedHome: movedTo } = args
    let savedMove =
      !movedTo && (args.hitHome || args.hitAccount !== undefined)
        ? this.move(args.provider, args.hitAccount, args.selectedAccount, args.now)
        : null
    movedTo = savedMove ? home : movedTo
    const openWorkBlocksMove = Boolean(
      (movedTo || (args.hitAccount !== undefined && args.selectedAccount !== undefined)) &&
      (await args.hasOpenWork())
    )
    if (movedTo && openWorkBlocksMove) {
      home = args.hitHome ?? home
      movedTo = null
      savedMove = null
    }
    const { selectedAccount } = args
    const blocked: BlockedSavedAccount | null =
      !openWorkBlocksMove &&
      selectedAccount !== undefined &&
      ((!movedTo && args.hitAccount === selectedAccount) ||
        (savedMove?.limitedUntil !== undefined && savedMove.limitedUntil > args.now))
        ? { provider: args.provider, accountId: selectedAccount }
        : null
    return { home, movedTo, savedMove, blocked }
  }

  clear(): void {
    this.resets.clear()
    this.blockedBySession.clear()
  }
}
