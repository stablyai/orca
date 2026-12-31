import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { appendJournalSqlEvent } from '../maintenance/journal-sql-event-tail'
import { readJournalDomainOutline } from './journal-domain-outline'
import { saveJournalDomainOutlineCache } from './journal-outline-checkpoint'

const TARGET = { sessionId: 'chat', epoch: 'epoch' }

/** A chat of three answered questions, q1 to q3. */
function openChat() {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1);
    BEGIN`)
  let head = 0
  const commit = (itemId: string, removedItemIds: string[] = [], sequence = head) =>
    appendJournalSqlEvent(db, TARGET, head, head, {
      items: removedItemIds.length ? [] : [{ itemId, revision: 1, sequence, sequenceIndex: 0 }],
      submissions: [],
      cards: [],
      removedItemIds
    })
  const write = (itemId: string, turn: number | null, body: AgentJournalItemBody, at?: number) => {
    head++
    const sequence = at ?? head
    writeJournalDomainCurrentItem(db, TARGET, {
      item: {
        itemId,
        revision: 1,
        sequence,
        observedAt: 1,
        body,
        turnScope: turn === null ? { kind: 'thread' } : { kind: 'turn', turnItemId: `t${turn}` }
      },
      ordinal: head,
      hidden: false,
      ownerFence: 1
    })
    commit(itemId, [], sequence)
  }
  const say = (itemId: string, turn: number | null, role: 'user' | 'assistant', at?: number) =>
    write(itemId, turn, { kind: 'message', role, blocks: [{ type: 'text', text: itemId }] }, at)
  const ask = (turn: number) => {
    say(`q${turn}`, null, 'user')
    write(`t${turn}`, turn, {
      kind: 'turn',
      turnId: `t${turn}`,
      state: 'completed',
      userItemId: `q${turn}`
    })
    say(`a${turn}`, turn, 'assistant')
  }
  const remove = (...itemIds: string[]) => {
    head++
    for (const itemId of itemIds) {
      db.prepare('DELETE FROM journal_items WHERE item_id=?').run(itemId)
    }
    commit('', itemIds)
  }
  const read = () => {
    const scope = new JournalSqlScope(db, TARGET.sessionId, TARGET.epoch)
    const { outline, cache } = readJournalDomainOutline(scope, 1_000_000)
    return { cache, replies: outline.entries.map((entry) => `${entry.preview}:${entry.reply}`) }
  }
  ask(1)
  ask(2)
  ask(3)
  return { db, ask, say, remove, read }
}

it('never serves a saved question after its reply changed or a rewind removed it', () => {
  const { db, ask, say, remove, read } = openChat()
  try {
    expect(saveJournalDomainOutlineCache(db, read().cache!)).toBe(true)
    // Placed inside the finished first turn, where no row after the saved part names it.
    say('late', 1, 'assistant', 3)
    ask(4)
    expect(read().replies).toEqual(['q1:late', 'q2:a2', 'q3:a3', 'q4:a4'])

    expect(saveJournalDomainOutlineCache(db, read().cache!)).toBe(true)
    remove('q3', 't3', 'a3', 'q4', 't4', 'a4')
    ask(5)
    expect(read().replies).toEqual(['q1:late', 'q2:a2', 'q5:a5'])
  } finally {
    db.close()
  }
})

it('refuses a save when what it covers changed after the read, and keeps the newer of two', () => {
  const { db, ask, say, remove, read } = openChat()
  try {
    const beforeReply = read().cache!
    say('late', 1, 'assistant', 3)
    expect(saveJournalDomainOutlineCache(db, beforeReply)).toBe(false)

    ask(4)
    const older = read().cache!
    ask(5)
    const newer = read().cache!
    expect(saveJournalDomainOutlineCache(db, newer)).toBe(true)
    expect(saveJournalDomainOutlineCache(db, older)).toBe(false)
    expect(read().replies).toEqual(['q1:late', 'q2:a2', 'q3:a3', 'q4:a4', 'q5:a5'])

    remove('q4', 't4', 'a4', 'q5', 't5', 'a5')
    expect(saveJournalDomainOutlineCache(db, newer)).toBe(false)
  } finally {
    db.close()
  }
})
