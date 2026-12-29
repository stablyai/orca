import type Database from '../../../sqlite/sync-database'
import type { JournalHistoryResolution } from '../writing/journal-writer-step'
import { codexHelperSettlement } from '../../../codex/history/journal-views/codex-history-helper-view'
import * as lifecycle from '../item-lifecycle/journal-domain-lifecycle'

export function recordCodexHelperSettlement(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  id: string,
  fence: number,
  { serializedMutations, codexHelperQueue: queue, toolTurns }: JournalHistoryResolution
): boolean {
  if (!id.startsWith('codex-helper-')) {
    return false
  }
  if (!serializedMutations.length && !toolTurns) {
    lifecycle.claimJournalSettlementFence(db, target, fence)
  }
  const [kind, hash, turns, state, , turn, proof] = id.slice('codex-helper-'.length).split(':', 7)
  const remove = (name: string) => {
    const key = `codex-helper-${name}:${hash}`
    db.prepare(
      `DELETE FROM journal_settlements WHERE session_id=? AND epoch=? AND settlement_id>=? AND settlement_id<?`
    ).run(target.sessionId, target.epoch, `${key}:`, `${key};`)
  }
  if (kind === 'limit' && proof && turn) {
    lifecycle.recordSettlement(db, target, `codex-helper-snapshot:${hash}:${turn}`)
  } else if (turns && (kind === 'finished' || kind === 'live')) {
    const clear = db.prepare(
      'DELETE FROM journal_settlements WHERE session_id=? AND epoch=? AND settlement_id=?'
    )
    for (const key of turns.split(',')) {
      clear.run(target.sessionId, target.epoch, `codex-helper-snapshot:${hash}:${key}`)
    }
  }
  if (kind !== 'queue') {
    if (kind !== 'progress' || queue) {
      remove('limit')
    }
    remove('live')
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
      lifecycle.recordSettlement(db, target, `${key}:${JSON.stringify(ids)}`)
    }
    if (kind === 'progress') {
      pending(queue.lineage)
      lifecycle.recordSettlement(db, target, `codex-helper-limit:${hash}:0:retry:${turns}`)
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
  const retry = state === 'retry' || state === 'unavailable'
  if (kind === 'finished' || (kind === 'limit' && !retry)) {
    remove('ancestry')
  }
  if (!serializedMutations.length) {
    lifecycle.recordSettlement(db, target, id)
  }
  return !serializedMutations.length
}
