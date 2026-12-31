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

/** A chat with one answered question. */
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
  const answer = (turn: number, userItemId?: string) => {
    write(`t${turn}`, turn, { kind: 'turn', turnId: `t${turn}`, state: 'completed', userItemId })
    say(`a${turn}`, turn, 'assistant')
  }
  const ask = (turn: number) => {
    say(`q${turn}`, null, 'user')
    answer(turn, `q${turn}`)
  }
  /** A message sent from Orca, accepted under the ID the provider gave it. */
  const send = (id: string, providerItemId: string) => {
    say(`orca:${id}`, null, 'user')
    db.prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,
      attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,outline_json,payload_json)
      VALUES('chat','epoch',?,?,0,1,?,?,1,?,'accepted',?,'{}')`).run(
      id,
      head,
      `orca:${id}`,
      head,
      id,
      JSON.stringify({ clientMessageId: id, dispatchState: 'accepted', providerItemId })
    )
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
  return { db, answer, ask, say, send, remove, read }
}

it('never serves a saved question that a later row, reply or rewind changed', () => {
  const { db, answer, ask, say, send, remove, read } = openChat()
  const save = () => expect(saveJournalDomainOutlineCache(db, read().cache!)).toBe(true)
  try {
    // A turn names an ID nobody holds yet; the first message to get it owns every such reply.
    answer(2, 'provider')
    ask(3)
    save()
    send('one', 'provider')
    expect(read().replies).toEqual(['q1:a1', 'q3:a3', 'orca:one:a2'])
    ask(4)
    save()
    send('two', 'provider')
    answer(5, 'provider')
    const owned = ['q3:a3', 'orca:one:a5', 'q4:a4', 'orca:two:undefined']
    expect(read().replies).toEqual(['q1:a1', ...owned])

    // Placed inside the finished first turn, where no later row names it.
    say('late', 1, 'assistant', 3)
    ask(6)
    save()
    ask(7)
    expect(read().replies).toEqual(['q1:late', ...owned, 'q6:a6', 'q7:a7'])
    save()
    remove('q6', 't6', 'a6', 'q7', 't7', 'a7')
    ask(8)
    expect(read().replies).toEqual(['q1:late', ...owned, 'q8:a8'])
  } finally {
    db.close()
  }
})

it('reads an unchanged chat once and refuses a save that changed or fell behind meanwhile', () => {
  const { db, answer, ask, say, remove, read } = openChat()
  try {
    expect(saveJournalDomainOutlineCache(db, read().cache!)).toBe(true)
    expect(read()).toEqual({ cache: undefined, replies: ['q1:a1'] })

    ask(2)
    ask(3)
    const beforeReply = read().cache!
    say('late', 1, 'assistant', 3)
    expect(saveJournalDomainOutlineCache(db, beforeReply)).toBe(false)

    const older = read().cache!
    ask(4)
    const newer = read().cache!
    expect(saveJournalDomainOutlineCache(db, newer)).toBe(true)
    expect(saveJournalDomainOutlineCache(db, older)).toBe(false)
    expect(read().replies).toEqual(['q1:late', 'q2:a2', 'q3:a3', 'q4:a4'])

    remove('q3', 't3', 'a3', 'q4', 't4', 'a4')
    expect(saveJournalDomainOutlineCache(db, newer)).toBe(false)

    ask(5)
    const beforeMove = read().cache!
    say('q1', null, 'user')
    expect(saveJournalDomainOutlineCache(db, beforeMove)).toBe(false)

    // As older chats were saved: only its place says which message this turn answers.
    answer(6)
    ask(7)
    expect(read().cache).toMatchObject({ sequence: -1 })
  } finally {
    db.close()
  }
})
