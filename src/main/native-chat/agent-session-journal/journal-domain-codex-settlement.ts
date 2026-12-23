import type Database from '../../sqlite/sync-database'
import type { JournalHistoryResolution } from './writing/journal-writer-step'
import { codexHelperSettlement } from '../../codex/history/journal-views/codex-history-helper-view'
import { recordJournalDomainSettlement } from './journal-domain-lifecycle'

/** Run only after the writer has checked the cursor and all revisions. */
export function recordCodexHelperSettlement(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  id: string,
  { serializedMutations, codexHelperQueue: queue }: JournalHistoryResolution
): boolean {
  if (!id.startsWith('codex-helper-')) {
    return false
  }
  const [kind, hash, , version] = id.slice('codex-helper-'.length).split(':', 4)
  const remove = (name: string) => {
    const key = `codex-helper-${name}:${hash}`
    db.prepare(
      `DELETE FROM journal_settlements WHERE session_id=? AND epoch=? AND settlement_id>=? AND settlement_id<?`
    ).run(target.sessionId, target.epoch, `${key}:`, `${key};`)
  }
  remove('limit')
  if (kind !== 'live' && kind !== 'queue') {
    remove('live')
  }
  if (kind !== 'finished' && kind !== 'queue') {
    remove('finished')
  }
  if (queue) {
    if (serializedMutations.length) {
      throw new Error('invalid-codex-helper-queue')
    }
    const last = db.prepare(`SELECT 1 FROM journal_settlements
      WHERE session_id=? AND epoch=? AND settlement_id>=? AND settlement_id<?
      AND settlement_id NOT LIKE '%:retry:%' AND settlement_id NOT LIKE '%:unavailable:%' LIMIT 1`)
    const saved = (key: string) => last.get(target.sessionId, target.epoch, `${key}:`, `${key};`)
    const pending = (ids: string[]) => {
      const key = codexHelperSettlement(ids[0]!, 'ancestry')
      recordJournalDomainSettlement(db, target, `${key}:${JSON.stringify(ids)}`)
    }
    if (kind === 'progress') {
      pending(queue.lineage)
    }
    for (const child of queue.children) {
      if (!saved(codexHelperSettlement(child)) && !saved(codexHelperSettlement(child, 'limit'))) {
        pending([child, ...queue.lineage])
      }
    }
    if (kind !== 'limit') {
      return true
    }
  }
  const retry = version === 'retry' || version === 'unavailable'
  if (kind === 'finished' || (kind === 'limit' && !retry)) {
    remove('ancestry')
  }
  if (serializedMutations.length) {
    return false
  }
  recordJournalDomainSettlement(db, target, id)
  return true
}
