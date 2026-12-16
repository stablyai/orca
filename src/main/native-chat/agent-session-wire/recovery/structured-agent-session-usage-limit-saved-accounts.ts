// Where one home holds several saved accounts (agy's), a limited chat moves when the selected saved
// account is another than the one its cut hit. Each account's (and group's) last known reset is
// kept, so moving to an account still out of quota on the same group waits instead of releasing.

import { agyRecordQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import { isUnnamedAgyLogin } from '../../../antigravity/login/agy-login-key'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionLaunchedAccountRoute } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'

/** A move to another saved account in the same home; `limitedUntil` when that account is still out;
 *  `renewed` when an early reset freed the same account, so its live agent stays. */
export type UsageLimitSavedAccountMove = { account: string; limitedUntil?: number; renewed?: true }

export class UsageLimitSavedAccountResets {
  private readonly resets = new Map<string, number>()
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

  /** Notes a quota cut's reset on the account it hit, when the launch's route names that account. */
  noteCut(
    provider: string | undefined,
    hit: string | undefined,
    route: AgentSessionLaunchedAccountRoute | undefined,
    limited: Pick<HostUsageLimitCut, 'resetsAt' | 'switchOnly' | 'signedOut'>,
    group: string,
    now: number
  ): void {
    const quota = limited.signedOut ? limited.signedOut.cause === 'quota' : !limited.switchOnly
    const attributable = limited.signedOut || route === 'managed' || route === 'system'
    const named = !isUnnamedAgyLogin(provider, hit)
    if (provider !== undefined && quota && attributable && named) {
      const resetsAt = limited.signedOut ? limited.signedOut.resetsAt : limited.resetsAt
      this.note(provider, hit, resetsAt, group, now)
    }
  }

  /** The cut on `hit` resets at `resetsAt`; a later reset for the same account+group wins. */
  note(
    provider: string,
    hit: string | undefined,
    resetsAt: number | undefined,
    group = '',
    now?: number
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
    this.resets.set(key, Math.max(this.resets.get(key) ?? resetsAt, resetsAt))
  }

  pruneExpired(now: number): void {
    for (const [key, until] of this.resets) {
      if (until <= now) {
        this.resets.delete(key)
      }
    }
  }

  get size(): number {
    return this.resets.size
  }

  /** The move a chat makes now, or null when its launch would run on the account its cut hit. */
  move(
    provider: string,
    hit: string | undefined,
    selected: string | undefined,
    now: number,
    group = ''
  ): UsageLimitSavedAccountMove | null {
    if (hit === undefined || selected === undefined || hit === selected) {
      return null
    }
    const keys = group === 'all' ? ['gemini', '3p', 'all'] : group ? [group, 'all'] : ['']
    let until: number | undefined
    for (const candidate of keys) {
      const value = this.resets.get(JSON.stringify([provider, selected, candidate]))
      if (value !== undefined) {
        until = until === undefined ? value : Math.max(until, value)
      }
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
