import { createHash } from 'node:crypto'
import { agentSessionLeaseIsReleased } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { isPersistedAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionRecord } from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type {
  ChatMoveAnswer,
  ChatMoveIdentity
} from '#shared/rpc-contract/chat-move/chat-move-params'
import type Database from '../../../sqlite/sync-database'
import {
  readSavedMove,
  type ChatMoveCommand,
  type MoveResult
} from '../../../runtime/agent-session/records/agent-session-move'
import { readJournalDomainQueueList } from '../queued-messages/journal-domain-queue-reads'
import type { AgentSessionStoreRowWrites } from '../writing/journal-writer-store-row-changes'

export function chatMoveProof(db: Database.Database, sessionId: string) {
  const head = db
    .prepare('SELECT epoch,submissions_revision FROM journal_chat_state WHERE session_id=?')
    .get(sessionId)
  if (!head?.epoch) {
    throw new Error('chat_move_missing')
  }
  const epoch = String(head.epoch)
  const last = db
    .prepare(`SELECT item_id,revision,sequence,sequence_index,ordinal FROM journal_items
    INDEXED BY journal_items_visible_position WHERE session_id=? AND epoch=? AND hidden=0
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(sessionId, epoch)
  const cards = readJournalDomainQueueList(db, { sessionId, epoch })
  return createHash('sha256')
    .update(JSON.stringify([head, last, cards]))
    .digest('hex')
}

type Source = Pick<ChatMoveIdentity, 'sessionId' | 'installationId' | 'copy'>
function decide(
  db: Database.Database,
  id: string,
  source: Source,
  answer?: 'arrived' | 'cancelled'
): ChatMoveAnswer {
  const key = `chat.move:${id}`
  const row = db.prepare('SELECT value FROM agent_session_store_meta WHERE key=?').get(key)
  const { installationId, sessionId, copy } = source
  // A receipt for another copy than the one locked is a conflict, never an arrival.
  const encode = (result: string) =>
    JSON.stringify([installationId, sessionId, result, ...(copy ? [copy] : [])])
  if (row) {
    if (answer === 'arrived') {
      throw new Error('chat_move_decided')
    }
    if (row.value === encode('arrived')) {
      return 'arrived'
    }
    if (row.value === encode('cancelled')) {
      return 'cancelled'
    }
    throw new Error('chat_move_conflict')
  }
  if (!answer) {
    return 'absent'
  }
  db.prepare('INSERT INTO agent_session_store_meta (key,value) VALUES (?,?)').run(
    key,
    encode(answer)
  )
  return answer
}

/** The installation transaction is the last word, even if cancel arrived after staging. */
export function commitChatArrival(db: Database.Database, id: string, source: Source) {
  decide(db, id, source, 'arrived')
}

export function applyChatMove(
  db: Database.Database,
  command: ChatMoveCommand,
  writes: AgentSessionStoreRowWrites
): MoveResult {
  const { identity, action } = command
  const { sessionId: id, targetSessionId } = identity
  if (action === 'decision' || action === 'cancel') {
    return decide(db, targetSessionId, identity, action === 'cancel' ? 'cancelled' : undefined)
  }
  const row = db.prepare('SELECT record_json FROM agent_session_records WHERE session_id=?').get(id)
  const raw: unknown = row && JSON.parse(String(row.record_json))
  const saved = readSavedMove(id, raw)
  const save = (next: unknown) => {
    if (!isPersistedAgentSessionRecord(next) && !readSavedMove(id, next)) {
      throw new Error('chat_move_failed')
    }
    writes.records.upsert.push([id, JSON.stringify(next)])
    writes.move = id
  }
  if (saved) {
    const { move, restored } = saved
    if (
      move.targetSessionId !== targetSessionId ||
      move.targetInstallationId !== identity.targetInstallationId ||
      move.installationId !== identity.installationId
    ) {
      return 'changed'
    }
    if (action === 'lock' || (action === 'finish' && move.state === 'moved')) {
      return move.state
    }
    if (action === 'release') {
      if (move.state !== 'locked') {
        return 'changed'
      }
      save(restored)
      return 'released'
    }
    if (action === 'point' && move.state !== 'moved') {
      return 'changed'
    }
    const next = action === 'point' ? { ...move, ...command.target, label: command.label } : move
    if (next.sessionId !== id || next.installationId !== identity.installationId) {
      return 'changed'
    }
    save({
      ...restored,
      move: { ...next, state: 'moved' },
      lease: { ...restored.lease, minimumNextFence: 'moved' }
    })
    return 'moved'
  }
  if (!isPersistedAgentSessionRecord(raw) || raw.sessionId !== id) {
    return 'changed'
  }
  if (action === 'release') {
    return 'released'
  }
  if (action !== 'lock') {
    return 'changed'
  }
  const record = decodePersistedAgentSessionRecord(raw).record
  const clear = record.conversationCommand
  if (
    !agentSessionLeaseIsReleased(record.lease) ||
    record.lease.ownerProcess ||
    db
      .prepare(`SELECT 1 FROM journal_items i JOIN journal_chat_state c USING(session_id,epoch)
      WHERE i.session_id=? AND hidden=0 AND (lifecycle_state IN ('running','pending') OR live_work=1) LIMIT 1`)
      .get(id) ||
    record.rewind?.phase === 'prepared' ||
    record.rewind?.phase === 'provider-succeeded' ||
    (clear?.command === 'clear' &&
      (clear.phase === 'prepared' || clear.state === 'unknown' || clear.replacementSessionId)) ||
    db
      .prepare(`SELECT 1 FROM journal_submission_attempts s JOIN journal_chat_state c USING(session_id,epoch)
      WHERE s.session_id=? AND s.current=1 AND s.dispatch_state='pending' LIMIT 1`)
      .get(id) ||
    chatMoveProof(db, id) !== command.proof
  ) {
    return 'changed'
  }
  save({
    ...raw,
    move: {
      ...identity,
      label: command.label,
      cut: command.cut,
      state: 'locked',
      minimumNextFence: raw.lease.minimumNextFence
    },
    lease: { ...raw.lease, minimumNextFence: 'moved' }
  })
  return 'locked'
}
