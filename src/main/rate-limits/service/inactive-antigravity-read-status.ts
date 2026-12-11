import type {
  AntigravityAccountUsage,
  InactiveAntigravityRead,
  InactiveAntigravityReadStatus,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

type Status = InactiveAntigravityReadStatus

/** Inactive reads run only on a non-Windows host target; elsewhere every inactive account is never read. */
export function publishedInactiveAntigravityReads(
  readStatus: ReadonlyMap<string, Status>,
  target: RateLimitRuntimeTarget,
  accounts: readonly AntigravityAccountUsage[],
  platform: NodeJS.Platform = process.platform
): InactiveAntigravityRead[] {
  return target.runtime === 'host' && platform !== 'win32'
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

/** One pass's edits to the per-account read outcomes; publishes only real changes. */
export function createReadStatusPass(readStatus: Map<string, Status>, publish: () => void) {
  const beforePass = new Map<string, Status>()
  const handedOff = new Set<string>()
  let changed = false
  const put = (id: string, status: Status | null): void => {
    if (readStatus.get(id) === (status ?? undefined)) {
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
    /** Another read owns this account's ok result; that read clears "reading" once it saves it. */
    handOff(id: string): void {
      handedOff.add(id)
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
