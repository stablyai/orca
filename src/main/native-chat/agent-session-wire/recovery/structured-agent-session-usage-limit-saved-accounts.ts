// Where one home holds several saved accounts (agy's), a limited chat moves when the selected saved
// account is another than the one its cut hit. Each account's (and group's) last known reset is
// kept, so moving to an account still out of quota on the same group waits instead of releasing.

import type { LocalCooldown } from '#shared/settings/account-fallback-cooldowns'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { agyRecordQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** A move to another saved account in the same home; `limitedUntil` when that account is still out;
 *  `renewed` when an early reset freed the same account, so its live agent stays. */
export type UsageLimitSavedAccountMove = {
  account: string
  limitedUntil?: number
  renewed?: true
  /** Freed by a reading alone: only the chat's own first continue may use it. */
  earlyTry?: true
}

export class UsageLimitSavedAccountResets {
  private readonly resets = new Map<string, LocalCooldown>()
  private readonly agyGroups = new Map<string, { cursor: string | undefined; group: string }>()

  groupFor(
    id: string,
    record: Pick<AgentSessionRecord, 'provider' | 'providerHandleChain'> | null | undefined
  ): string {
    return agyRecordQuotaGroup(record, this.agyGroups, id)
  }

  retain(shown: ReadonlySet<string>): void {
    for (const id of this.agyGroups.keys()) {
      if (!shown.has(id)) {
        this.agyGroups.delete(id)
      }
    }
  }

  /** The cut on `hit` resets at `resetsAt`; a later reset for the same account+group wins. */
  note(
    provider: string,
    hit: string | undefined,
    resetsAt: number | undefined,
    group = '',
    now?: number,
    refusedAt = -Infinity
  ): void {
    if (
      hit === undefined ||
      resetsAt === undefined ||
      !Number.isFinite(resetsAt) ||
      (now !== undefined && resetsAt <= now)
    ) {
      return
    }
    const key = JSON.stringify([provider, hit, group])
    const prior = this.resets.get(key)
    this.resets.set(key, {
      until: Math.max(prior?.until ?? resetsAt, resetsAt),
      refusedAt: Math.max(prior?.refusedAt ?? -Infinity, Math.min(refusedAt, now ?? Date.now()))
    })
  }

  pruneExpired(now: number): void {
    for (const [key, { until }] of this.resets) {
      if (until <= now) {
        this.resets.delete(key)
      }
    }
  }

  get size(): number {
    return this.resets.size
  }

  move(
    provider: string,
    hit: string | undefined,
    selected: string | undefined,
    now: number,
    group = '',
    hold?: AutomaticSwitchAdapter['targetHold']
  ): UsageLimitSavedAccountMove | null {
    if (hit === undefined || selected === undefined || (hit === selected && !hold)) {
      return null
    }
    const keys = group === 'all' ? ['gemini', '3p', 'all'] : group ? [group, 'all'] : ['']
    let noted = false
    let until: number | undefined
    for (const candidate of keys) {
      const entry = this.resets.get(JSON.stringify([provider, selected, candidate]))
      if (!entry || entry.until <= now) {
        continue
      }
      noted = true
      if (!hold || hold(selected, candidate, now, entry) !== undefined) {
        until = Math.max(until ?? entry.until, entry.until)
      }
    }
    if (hit === selected) {
      return noted && until === undefined
        ? { account: selected, renewed: true, earlyTry: true }
        : null
    }
    return until !== undefined && until > now
      ? { account: selected, limitedUntil: until }
      : { account: selected }
  }

  clear(): void {
    this.resets.clear()
    this.agyGroups.clear()
  }
}
