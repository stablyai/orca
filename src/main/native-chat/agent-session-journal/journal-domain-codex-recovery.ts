import { codexHelperSettlement } from '../../codex/history/journal-views/codex-history-helper-view'
import type { JournalSqlScope } from './journal-sql-scope'

const HELPER_RETRY_MS = 60_000
const HELPER_CAP = 64
const RANGE = 'session_id=? AND epoch=? AND settlement_id>=? AND settlement_id<?'

export function codexHelperRecovery(
  scope: JournalSqlScope,
  cards?: Map<string, string | null>,
  prior?: ReadonlyMap<string, string | null>
) {
  const { db, prefix } = scope
  const last = db.prepare(`SELECT settlement_id FROM journal_settlements WHERE ${RANGE}
    ORDER BY settlement_id DESC LIMIT 1`)
  const read = (key: string) => last.get(...prefix, `${key}:`, `${key};`)
  const limit = (id: string) => {
    const key = codexHelperSettlement(id, 'limit')
    const [, , time, version] = String(read(key)?.settlement_id ?? '').split(':')
    return { time: Number(time), version }
  }
  const canRetry = (id: string, ancestor = false) => {
    const { version, time } = limit(id)
    // A large parent still supplies the inherited IDs from its summaries.
    if (!version || version === 'retry' || (ancestor && version.startsWith('full-'))) {
      return true
    }
    const age = Date.now() - time
    return version === 'unavailable' && (age < 0 || age >= HELPER_RETRY_MS)
  }
  if (cards) {
    const parents = new Map<string, boolean>()
    const retryParent = (id: string) => {
      const allowed = parents.get(id) ?? canRetry(id, true)
      parents.set(id, allowed)
      return allowed
    }
    const pending = db
      .prepare(`SELECT settlement_id FROM journal_settlements WHERE ${RANGE}`)
      .iterate(...prefix, 'codex-helper-ancestry:', 'codex-helper-ancestry;')
    for (const row of pending) {
      if (cards.size >= HELPER_CAP) {
        break
      }
      const marker = String(row.settlement_id)
      const chain: string[] = JSON.parse(marker.slice(marker.indexOf('[')))
      const missing = chain.filter((id) => !cards.has(id)).toReversed()
      const eligible = (id: string) => (id === chain[0] ? canRetry(id) : retryParent(id))
      if (cards.size + missing.length > HELPER_CAP || !missing.every(eligible)) {
        continue
      }
      for (const [index, id] of chain.entries()) {
        if (!cards.has(id)) {
          cards.set(id, chain[index + 1] ?? null)
        }
      }
    }
  }
  const working = cards ?? prior
  const active = new Set(working ? [...working.keys(), ...working.values()] : [])
  return {
    limit,
    needsReplay({ id }: { id: string }) {
      // A working helper can have resumed after a completed import. Keep its spawn turn.
      return active.has(id) || (!read(codexHelperSettlement(id)) && canRetry(id))
    }
  }
}
