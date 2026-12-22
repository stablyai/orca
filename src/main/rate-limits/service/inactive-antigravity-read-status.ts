import type { InactiveAntigravityUsageRecordInput } from '../../antigravity/native-account-inactive-usage'
import { supportsInactiveAntigravityUsageOnPlatform } from '../providers/antigravity/antigravity-usage-command'
import type {
  AntigravityAccountUsage,
  InactiveAntigravityRead,
  InactiveAntigravityReadStatus,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

type Status = InactiveAntigravityReadStatus

/** Inactive reads run only on supported host platforms; elsewhere every inactive account is never read. */
export function publishedInactiveAntigravityReads(
  readStatus: ReadonlyMap<string, Status>,
  target: RateLimitRuntimeTarget,
  accounts: readonly AntigravityAccountUsage[],
  platform: NodeJS.Platform = process.platform
): InactiveAntigravityRead[] {
  return target.runtime === 'host' && supportsInactiveAntigravityUsageOnPlatform(platform)
    ? [...readStatus].map(([accountId, status]) => ({ accountId, status }))
    : neverReadAntigravityAccounts(accounts)
}

export function neverReadAntigravityAccounts(
  accounts: readonly AntigravityAccountUsage[]
): InactiveAntigravityRead[] {
  return accounts
    .filter((account) => !account.active)
    .map((account) => ({ accountId: account.accountId, status: 'not-read' }))
}

/** Accounts whose ok reading the vault actually kept; it skips a read whose credential changed mid-read. */
export function savedReadingIds(
  saved: readonly AntigravityAccountUsage[],
  inputs: readonly InactiveAntigravityUsageRecordInput[]
): string[] {
  return inputs
    .filter((input) => {
      const kept = saved.find((a) => a.accountId === input.accountId)?.rateLimits
      return (
        input.limits?.status === 'ok' && kept != null && kept.updatedAt >= input.limits.updatedAt
      )
    })
    .map((input) => input.accountId)
}

/** One pass's edits to the per-account read outcomes; publishes only real changes. */
export function createReadStatusPass(readStatus: Map<string, Status>, publish: () => void) {
  const beforePass = new Map<string, Status>()
  const handedOff = new Set<string>()
  let changed = false
  const put = (id: string, status: Status | null): void => {
    // A handed-off read is settled by the read that owns it, never by this pass.
    if (handedOff.has(id) || readStatus.get(id) === (status ?? undefined)) {
      return
    }
    if (status) {
      readStatus.set(id, status)
    } else {
      readStatus.delete(id)
    }
    changed = true
  }
  // Why: each push re-sends the whole usage state to every client.
  const flush = (): void => {
    if (changed) {
      changed = false
      publish()
    }
  }
  return {
    get: (id: string) => readStatus.get(id),
    put,
    flush,
    set(ids: Iterable<string>, status: Status | null): void {
      for (const id of ids) {
        put(id, status)
      }
      flush()
    },
    keepOnly(ids: ReadonlySet<string>, unsupportedSignIns: readonly string[]): void {
      for (const [id, status] of readStatus) {
        if (
          !ids.has(id) ||
          (status === 'unsupported-sign-in' && !unsupportedSignIns.includes(id))
        ) {
          put(id, null)
        }
      }
      unsupportedSignIns.forEach((id) => put(id, 'unsupported-sign-in'))
    },
    markReading(ids: readonly string[]): void {
      for (const id of ids) {
        const prior = readStatus.get(id)
        if (prior && prior !== 'reading') {
          beforePass.set(id, prior)
        }
      }
      this.set(ids, 'reading')
    },
    /** A flushed batch: saved reads settle, a failed save fails them, a skipped save stays reading for finish(). */
    settleFlush(
      saved: readonly AntigravityAccountUsage[] | null,
      flushed: readonly InactiveAntigravityUsageRecordInput[]
    ): void {
      const read = flushed.filter((u) => u.limits).map((u) => u.accountId)
      this.set(saved ? savedReadingIds(saved, flushed) : read, saved ? null : 'failed')
    },
    /** Another read owns this account's ok result; that read clears "reading" once it saves it. */
    handOff(id: string): void {
      handedOff.add(id)
    },
    /** Restores an account's pre-pass status (or clears "reading") when a probe was skipped. */
    restore(id: string): void {
      put(id, beforePass.get(id) ?? null)
      flush()
    },
    /** A pass that ends early leaves its unread accounts as they were before it, not stuck reading. */
    finish(): void {
      for (const [id, status] of readStatus) {
        if (status === 'reading' && !handedOff.has(id)) {
          put(id, beforePass.get(id) ?? null)
        }
      }
      flush()
    }
  }
}
