import { statSync, type BigIntStats } from 'node:fs'
import type Database from '../../sqlite/sync-database'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import {
  ADOPTED_DESTINATION_CHANGED,
  adoptedSourceChanged,
  sameAdoptedInode,
  sameAdoptedTimes,
  type AdoptedHistoryInstall,
  type AdoptedSourceWitness
} from './history-import/journal-adopted-source-witness'

export function assertAdoptedDestinationReady(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  head: { lastSequence: number; contextBoundary: number },
  adoptedHistory: AdoptedHistoryInstall
): void {
  const hasCommittedSession =
    Boolean(
      db
        .prepare('SELECT 1 FROM agent_session_records WHERE session_id=? LIMIT 1')
        .get(target.sessionId)
    ) ||
    Boolean(
      db
        .prepare('SELECT 1 FROM agent_session_command_receipts WHERE session_id=? LIMIT 1')
        .get(target.sessionId)
    )
  if (
    (head.lastSequence > 1 && hasCommittedSession) ||
    head.lastSequence !== adoptedHistory.cursor.sequence ||
    journalContextEpoch(target.epoch, head.contextBoundary) !== adoptedHistory.cursor.epoch
  ) {
    throw Object.assign(new Error('The journal changed while its history was being imported.'), {
      code: ADOPTED_DESTINATION_CHANGED
    })
  }
}

export function assertAdoptedSourceWitness(witness: AdoptedSourceWitness): void {
  let current: BigIntStats | undefined
  try {
    current = statSync(witness.path, { bigint: true, throwIfNoEntry: false })
  } catch {
    throw adoptedSourceChanged()
  }
  if (
    !current?.isFile() ||
    !sameAdoptedInode(current, witness) ||
    current.size < witness.provedSize ||
    (current.size === witness.provedSize && !sameAdoptedTimes(current, witness))
  ) {
    throw adoptedSourceChanged()
  }
}
