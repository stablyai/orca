// Where one home holds several saved accounts (agy's), a limited chat moves when the selected saved
// account is another than the one its cut hit. Each account's (and group's) last known reset is
// kept, so moving to an account still out of quota on the same group waits instead of releasing.

import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import { agyRecordQuotaGroup } from '../../../antigravity/agy-quota-group'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** A move to another saved account in the same home; `limitedUntil` when that account is still out. */
export type UsageLimitSavedAccountMove = {
  account: string
  limitedUntil?: number
  scheduledReset?: number
}

export class UsageLimitSavedAccountResets {
  private readonly resets = new Map<string, number>()
  private readonly agyGroups = new Map<string, { cursor: string | undefined; group: string }>()

  noteLaunch(
    id: string,
    record: AgentSessionRecord | null,
    auto: StructuredAgentSessionHostDeps['usageLimitAutoContinue'],
    limited: Omit<HostUsageLimitCut, 'chain'>,
    hit: ReturnType<typeof usageLimitCutLaunch>,
    now: number
  ) {
    const normalizedHitAccountId =
      record && hit.accountId !== undefined
        ? (auto?.normalizeHitAccountId?.(record.provider, hit.accountId) ?? hit.accountId)
        : hit.accountId
    const savedGroup = this.groupFor(id, record)
    if (record && !limited.signedOut && (hit.route === 'managed' || hit.route === 'system')) {
      this.note(record.provider, normalizedHitAccountId, limited.resetsAt, savedGroup, now)
    }
    return { normalizedHitAccountId, savedGroup }
  }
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
