import type Database from '../../sqlite/sync-database'
import { codexHelperSettlement } from '../../codex/history/journal-views/codex-history-helper-view'
import type { JournalLifecycleIdentityMutationInput } from './writing/journal-lifecycle-mutation'
import type { JournalSqlScope } from './journal-sql-scope'
import { recordJournalDomainSettlement } from './journal-domain-lifecycle'

const HELPER_RETRY_MS = 60_000
const MAX_RECOVERING_HELPERS = 64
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
    const row = read(codexHelperSettlement(id, 'limit'))
    if (!row) {
      return undefined
    }
    const [, , time, version] = String(row.settlement_id).split(':')
    return { time: Number(time), version }
  }
  const canRetry = (id: string) => {
    const previous = limit(id)
    if (!previous || previous.version === 'retry') {
      return true
    }
    const age = Date.now() - previous.time
    return previous.version === 'unavailable' && (age < 0 || age >= HELPER_RETRY_MS)
  }
  if (cards) {
    addInterruptedCodexHelpers(scope, cards, canRetry)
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

// A partially committed helper can be nested under a parent that has already finished.
function addInterruptedCodexHelpers(
  { db, prefix }: JournalSqlScope,
  working: Map<string, string | null>,
  canRetry: (id: string) => boolean
): void {
  const pending = db
    .prepare(`SELECT settlement_id FROM journal_settlements WHERE ${RANGE} LIMIT ?`)
    .iterate(...prefix, 'codex-helper-pending:', 'codex-helper-pending;', MAX_RECOVERING_HELPERS)
  const parent = db.prepare(`SELECT json_extract(payload_json,'$.parentAgentId') AS parent
    FROM journal_items INDEXED BY journal_items_producer_attempt
    WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id=? LIMIT 1`)
  for (const row of pending) {
    let id = String(row.settlement_id).split(':').slice(2).join(':')
    const chain = new Map<string, string | null>()
    while (
      id &&
      !working.has(id) &&
      !chain.has(id) &&
      working.size + chain.size < MAX_RECOVERING_HELPERS
    ) {
      if (!canRetry(id)) {
        chain.clear()
        break
      }
      const item = parent.get(...prefix, id)
      if (!item) {
        break
      }
      const next = typeof item.parent === 'string' ? item.parent : null
      chain.set(id, next)
      id = next ?? ''
    }
    for (const [child, ancestor] of chain) {
      working.set(child, ancestor)
    }
  }
}

/** Run only after the writer has checked the cursor and all revisions. */
export function recordCodexHelperSettlement(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  id: string,
  mutations: readonly JournalLifecycleIdentityMutationInput[]
): boolean {
  if (!id.startsWith('codex-helper-')) {
    return false
  }
  const [kind, hash, , version] = id.split(':', 4)
  const remove = (name: string) => {
    const key = `codex-helper-${name}:${hash}`
    db.prepare(`DELETE FROM journal_settlements WHERE ${RANGE}`).run(
      target.sessionId,
      target.epoch,
      `${key}:`,
      `${key};`
    )
  }
  remove('limit')
  if (kind !== 'codex-helper-live') {
    remove('live')
  }
  if (kind !== 'codex-helper-finished') {
    remove('finished')
  }
  if (kind === 'codex-helper-progress') {
    const item = mutations[0]
    if (item?.kind === 'item' && item.linkage?.agentId) {
      recordJournalDomainSettlement(
        db,
        target,
        `codex-helper-pending:${hash}:${item.linkage.agentId}`
      )
    }
    return false
  }
  if (version !== 'retry' && version !== 'unavailable') {
    remove('pending')
  }
  if (mutations.length) {
    return false
  }
  recordJournalDomainSettlement(db, target, id)
  return true
}
