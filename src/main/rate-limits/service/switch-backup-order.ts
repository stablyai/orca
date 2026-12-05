import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { STALE_THRESHOLD_MS } from './service-types'

const SWITCH_BACKUP_READ_LIMIT = 2

export function pickSwitchBackups<T extends { id: string }>(
  accounts: readonly T[],
  ids: readonly string[],
  cache: ReadonlyMap<string, ProviderRateLimits>,
  attempts: Map<string, number>
): T[] {
  const byId = new Map(accounts.map((account) => [account.id, account]))
  for (const id of attempts.keys()) {
    if (!byId.has(id)) {
      attempts.delete(id)
    }
  }
  const now = Date.now()
  const selected: T[] = []
  for (const id of ids) {
    const account = byId.get(id)
    const reading = cache.get(id)
    const hasCurrentWindows =
      reading?.status === 'ok' &&
      reading.updatedAt >= now - STALE_THRESHOLD_MS &&
      [reading.session, reading.weekly, reading.monthly].some(Boolean) &&
      ![reading.session, reading.weekly, reading.monthly, reading.fableWeekly].some(
        (window) => window?.resetsAt != null && window.resetsAt <= now
      )
    if (!account || hasCurrentWindows || (reading?.usageMetadata?.retryAtMs ?? 0) > now) {
      continue
    }
    const last = attempts.get(id) ?? 0
    const before = selected.findIndex((other) => (attempts.get(other.id) ?? 0) > last)
    if (before !== -1) {
      selected.splice(before, 0, account)
      selected.length = Math.min(selected.length, SWITCH_BACKUP_READ_LIMIT)
    } else if (selected.length < SWITCH_BACKUP_READ_LIMIT) {
      selected.push(account)
    }
  }
  for (const { id } of selected) {
    attempts.set(id, now)
  }
  return selected
}
