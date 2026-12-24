// The posted-replies table was rebuilt once so several members can answer one post.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import Database from '../sqlite/sync-database'
import { BotGroupStore } from './bot-group-store'

// As v1.4.322 made it; its open runs these again on every start.
const RELEASED = `CREATE TABLE IF NOT EXISTS bot_group_posted_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL UNIQUE,
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, after_sequence INTEGER NOT NULL,
      reply_order INTEGER NOT NULL, turn_excerpt TEXT, reply_tie INTEGER);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_room
      ON bot_group_posted_replies(group_id, thread_id, after_sequence);
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_drop_posted_reply AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_posted_replies WHERE message_id = OLD.id; END;`
const RELEASED_INSERT = `INSERT INTO bot_group_posted_replies
      (operation_id, message_id, group_id, thread_id, after_sequence, reply_order, turn_excerpt, reply_tie)
      VALUES (?, ?, 'room', ?, ?, ?, ?, 1) ON CONFLICT DO NOTHING`

const THREAD = 'bot-group-thread-1'
const line = (id: string, threadId: string | undefined, bots: string[]) =>
  ({
    id,
    groupId: 'room',
    ...(threadId ? { threadId } : {}),
    author: { kind: 'owner' },
    text: id,
    createdAt: 1,
    turns: bots.map((bot) => ({
      operationId: `${id}-${bot}`,
      botId: bot,
      botName: bot,
      avatar: null,
      agent: 'claude',
      sessionId: `bot-group-member-${bot}`,
      reply: `${id} by ${bot}`
    }))
  }) satisfies Omit<BotGroupMessage, 'sequence'>

/** A database as the last release leaves it: three replies posted, the newest deleted since. */
function released() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-posted-replies-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'orchestration.db')
  const orca = new OrchestrationDb(path)
  const store = new BotGroupStore(orca)
  store.append(line('post', undefined, ['juno', 'milo']))
  store.append(line('threaded', THREAD, ['juno']))
  store.append(line('gone', undefined, ['juno']))
  orca.db.exec('DROP TABLE bot_group_posted_replies')
  orca.db.exec('DROP TRIGGER bot_group_messages_drop_posted_reply')
  orca.db.exec(RELEASED)
  const insert = orca.db.prepare(RELEASED_INSERT)
  for (const [id, thread, after] of [
    ['post', '', 1],
    ['threaded', THREAD, 2],
    ['gone', '', 3]
  ] as const) {
    insert.run(`${id}-juno`, id, thread, after, 10 + after, JSON.stringify({ kept: id }))
  }
  orca.db.exec("DELETE FROM bot_group_messages WHERE id = 'gone'")
  orca.close()
  return path
}

const rows = (db: Database) =>
  db
    .prepare(
      'SELECT id, operation_id, message_id, thread_id, after_sequence, reply_order, turn_excerpt, reply_tie FROM bot_group_posted_replies ORDER BY id'
    )
    .all()

function open(path: string) {
  const orca = new OrchestrationDb(path)
  onTestFinished(() => orca.close())
  return { orca, store: new BotGroupStore(orca) }
}

it('keeps released replies, their ids and the counter clients page by', () => {
  const path = released()
  const raw = new Database(path)
  const before = rows(raw)
  raw.close()
  const { orca, store } = open(path)
  expect(before).toHaveLength(2)
  expect(rows(orca.db)).toEqual(before)
  // A second member's answer to a post that already has one, past the deleted row's id.
  const post = store.message('post')!
  expect(
    store.roomReplies.postBotGroupReply(post, { after: 1, reply: 20 }, post.turns[1], {
      id: 'post',
      text: 'post'
    })
  ).toBe(true)
  const range = { first: 1, last: 9, throughId: 99 }
  const read = (thread?: string) =>
    [...store.roomReplies.listBotGroupRoomReplyWakes('room', thread, range)].map(
      ({ position, reply }) => [position.id, reply?.turn.reply, reply?.question?.text]
    )
  expect(read()).toEqual([
    [1, 'post by juno', undefined],
    [4, 'post by milo', 'post']
  ])
  expect(read(THREAD)).toEqual([[2, 'threaded by juno', undefined]])
  orca.db.exec("DELETE FROM bot_group_messages WHERE id = 'post'")
  expect(read()).toEqual([])
})

it('leaves the released table whole when the rebuild is cut, and finishes on the next open', () => {
  const path = released()
  const cut = new Database(path)
  const before = rows(cut)
  // The last step fails: something else holds the old table's name.
  cut.exec('CREATE VIEW holds AS SELECT id FROM bot_group_posted_replies')
  cut.exec('CREATE TABLE bot_group_posted_replies_previous (id INTEGER)')
  cut.close()
  const failing = new OrchestrationDb(path)
  expect(() => new BotGroupStore(failing)).toThrow()
  expect(rows(failing.db)).toEqual(before)
  failing.db.exec("DELETE FROM bot_group_messages WHERE id = 'threaded'")
  expect(rows(failing.db)).toHaveLength(1)
  failing.db.exec('DROP TABLE bot_group_posted_replies_previous; DROP VIEW holds')
  failing.close()
  const { orca, store } = open(path)
  expect(rows(orca.db)).toEqual(before.slice(0, 1))
  const post = store.message('post')!
  expect(store.roomReplies.postBotGroupReply(post, { after: 1, reply: 20 }, post.turns[1])).toBe(
    true
  )
})

it('takes the released build’s open and writes after the rebuild, and a newer database', () => {
  const path = released()
  const rebuilt = new OrchestrationDb(path)
  new BotGroupStore(rebuilt)
  rebuilt.close()
  const older = new Database(path)
  older.exec(RELEASED)
  older.prepare(RELEASED_INSERT).run('post-milo', 'post', '', 1, 30, null)
  expect(rows(older)).toHaveLength(3)
  older.pragma('user_version = 9999')
  older.close()
  const { orca, store } = open(path)
  expect(rows(orca.db)).toHaveLength(3)
  expect(orca.db.pragma('user_version', { simple: true })).toBe(9999)
  const range = { first: 1, last: 9, throughId: 99 }
  expect([...store.roomReplies.listBotGroupRoomReplyWakes('room', undefined, range)]).toHaveLength(
    2
  )
})
