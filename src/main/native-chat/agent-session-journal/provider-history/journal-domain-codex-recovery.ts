import { memoizeStringResult } from '../../../../shared/collections/string-result-cache'
import { codexHelperSettlement } from '../../../codex/history/journal-views/codex-history-helper-view'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

const HELPER_RETRY_MS = 60_000
const HELPER_CAP = 64
const RANGE = 'session_id=? AND epoch=? AND settlement_id>=? AND settlement_id<?'

export function codexHelperRecovery(
  { db, prefix }: JournalSqlScope,
  cards?: Map<string, string | null>,
  prior?: ReadonlyMap<string, string | null>,
  blocked?: ReadonlySet<string>
) {
  const last = db.prepare(`SELECT settlement_id FROM journal_settlements WHERE ${RANGE}
    ORDER BY settlement_id DESC LIMIT 1`)
  const read = (key: string) => last.get(...prefix, `${key}:`, `${key};`)
  const limit = (id: string) => {
    const key = codexHelperSettlement(id, 'limit')
    const [, , time, version, after] = String(read(key)?.settlement_id ?? '').split(':')
    const retryAfter = Number.isSafeInteger(Number(after)) ? Number(after) : undefined
    return { time: Number(time), version, retryAfter }
  }
  const canRetry = (id: string, ancestor = false) => {
    const { version, time } = limit(id)
    // An over-limit thread can still supply the summary IDs its descendants need.
    if (!version || version === 'retry' || (ancestor && version.startsWith('full-'))) {
      return true
    }
    const age = Date.now() - time
    return version === 'unavailable' && (age < 0 || age >= HELPER_RETRY_MS)
  }
  const queue: string[][] = []
  if (cards) {
    const taken = new Set(cards.keys().filter((id) => !blocked?.has(id)))
    const retryParent = memoizeStringResult((id) => canRetry(id, true), HELPER_CAP)
    const pending = db
      .prepare(`SELECT settlement_id FROM journal_settlements WHERE ${RANGE}`)
      .iterate(...prefix, 'codex-helper-ancestry:', 'codex-helper-ancestry;')
    for (const row of pending) {
      if (taken.size >= HELPER_CAP) {
        break
      }
      const marker = String(row.settlement_id)
      const chain: string[] = JSON.parse(marker.slice(marker.indexOf('[')))
      if (blocked && chain.some((id) => blocked.has(id))) {
        continue
      }
      const missing = chain.filter((id) => !taken.has(id)).toReversed()
      const eligible = (id: string) => (id === chain[0] ? canRetry(id) : retryParent(id))
      if (missing.length && taken.size + missing.length <= HELPER_CAP && missing.every(eligible)) {
        queue.push(chain)
        missing.forEach((id) => taken.add(id))
      }
    }
  }
  const working = cards ?? prior
  const active = new Set(working ? [...working.keys(), ...working.values()] : [])
  return {
    limit,
    snapshots(id: string) {
      const key = codexHelperSettlement(id, 'snapshot')
      return db
        .prepare(`SELECT settlement_id FROM journal_settlements WHERE ${RANGE}`)
        .all(...prefix, `${key}:`, `${key};`)
        .map((row) => decodeURIComponent(String(row.settlement_id).slice(key.length + 1)))
    },
    queue,
    needsReplay({ id }: { id: string }) {
      return active.has(id) || (!read(codexHelperSettlement(id)) && canRetry(id))
    }
  }
}
