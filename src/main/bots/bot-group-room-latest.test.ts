import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { botGroupRoomMailAddress } from '../../shared/bots/bot-group-room-mail'
import { BotGroupSchema } from '../../shared/bots/bot-group-schema'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import SyncDatabase from '../sqlite/sync-database'
import { sendBotGroupMessage } from './bot-group-delivery'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { collectRemoteAnswers } from './bot-group-remote-answers'
import { runtimeBotGroups } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { BOT_GROUP_ROOM_LATEST_BACKFILL_SQL, createBotGroupTables } from './bot-group-store-tables'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal })
  })
}))

const SESSION_MAIN = 'bot-group-member-alpha-main'
const SESSION_T = 'bot-group-member-alpha-t'
const SESSION_U = 'bot-group-member-alpha-u'

const PRE_EXISTING_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS bot_groups (id TEXT PRIMARY KEY, record TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bot_group_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
    group_id TEXT NOT NULL, record TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bot_group_operations (operation_id TEXT PRIMARY KEY, message_id TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bot_group_pending (operation_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, context TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bot_group_worker_operations (dispatch_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS bot_group_worker_operation ON bot_group_worker_operations(operation_id);
  CREATE INDEX IF NOT EXISTS bot_group_messages_room ON bot_group_messages(group_id, sequence);
  CREATE INDEX IF NOT EXISTS bot_group_messages_thread
    ON bot_group_messages(group_id, coalesce(json_extract(record, '$.threadId'), ''), sequence);
  CREATE TABLE IF NOT EXISTS bot_group_sidebar (group_id TEXT PRIMARY KEY, sidebar_order INTEGER, latest TEXT);
  CREATE TABLE IF NOT EXISTS bot_group_remote_asks (request_id TEXT PRIMARY KEY, message_id TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS bot_group_remote_asks_message ON bot_group_remote_asks(message_id);
  CREATE TABLE IF NOT EXISTS bot_group_remote_asks_scanned (id INTEGER PRIMARY KEY CHECK (id = 1), sequence INTEGER NOT NULL);
`

const PRE_EXISTING_TABLES = [
  'bot_groups',
  'bot_group_messages',
  'bot_group_operations',
  'bot_group_pending',
  'bot_group_worker_operations',
  'bot_group_sidebar',
  'bot_group_remote_asks',
  'bot_group_remote_asks_scanned'
] as const

const cleanups: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  journal.mockReset()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function openRawDb(name = 'store.db'): SyncDatabase {
  const db = new SyncDatabase(join(tempDir('orca-room-latest-raw-'), name))
  cleanups.push(() => db.close())
  return db
}

function openRuntime(onChanged?: (groupIds?: readonly string[]) => void) {
  const db = new OrchestrationDb(join(tempDir('orca-room-latest-'), 'orchestration.db'))
  cleanups.push(() => db.close())
  const runtime = {
    getOrchestrationDb: () => db,
    bots: {
      enabled: () => true,
      assertEnabled: () => {},
      list: () => [
        {
          id: 'bot-0',
          name: 'Alpha',
          hostId: 'local',
          avatar: null,
          agent: 'claude',
          paused: false
        }
      ]
    },
    notifyBotGroupsChanged: (groupIds?: readonly string[]) => {
      onChanged?.(groupIds)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { db, groups, store: groups.store }
}

function makeGroup(id: string, overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id,
    name: `Group ${id}`,
    hostId: 'local',
    revision: 1,
    folder: `/work/${id}`,
    folderWorkspaceId: `folder:${id}`,
    createdAt: 10,
    members: [{ botId: 'bot-0', sessionId: SESSION_MAIN }],
    threads: [
      {
        id: 'thread-t',
        createdAt: 20,
        title: 'Thread T',
        members: [{ botId: 'bot-0', sessionId: SESSION_T }]
      },
      {
        id: 'thread-u',
        createdAt: 30,
        title: 'Thread U',
        members: [{ botId: 'bot-0', sessionId: SESSION_U }]
      }
    ],
    replyMode: { kind: 'mentions' },
    ...overrides
  }
}

function replySnapshot(id: string, startedAt: number, completedAt: number, text: string) {
  const userItemId = `${id}-prompt`
  const bodies: AgentJournalItemBody[] = [
    {
      kind: 'turn',
      state: 'completed',
      turnId: id,
      userItemId,
      startedAt,
      completedAt,
      outcome: 'success'
    },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Question' }] },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  ]
  const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
    itemId: sequence === 0 ? id : sequence === 1 ? userItemId : `${id}-${sequence}`,
    revision: 1,
    sequence,
    observedAt: completedAt,
    turnScope: { kind: 'turn', turnItemId: id },
    body
  }))
  return {
    items,
    submissions: [journalSubmission({ clientMessageId: id, providerItemId: userItemId })]
  }
}

function readRoomLatestRows(db: SyncDatabase) {
  return db
    .prepare('SELECT group_id, room_id, at FROM bot_group_room_latest ORDER BY group_id, room_id')
    .all()
}

function insertRawMessage(
  db: SyncDatabase,
  id: string,
  groupId: string,
  createdAt: number,
  threadId?: string
): void {
  db.prepare('INSERT INTO bot_group_messages(id, group_id, record) VALUES (?, ?, ?)').run(
    id,
    groupId,
    JSON.stringify({
      id,
      groupId,
      ...(threadId ? { threadId } : {}),
      author: { kind: 'owner' },
      text: `msg-${id}`,
      createdAt,
      turns: []
    })
  )
}

describe('bot_group_room_latest schema and one-time backfill', () => {
  it('D-01 & D-15: creates bot_group_room_latest idempotently without altering existing tables or storing text', () => {
    const db = openRawDb()
    db.exec(PRE_EXISTING_SCHEMA_SQL)
    const before = Object.fromEntries(
      PRE_EXISTING_TABLES.map((table) => [table, db.prepare(`PRAGMA table_info(${table})`).all()])
    )

    expect(createBotGroupTables(db)).toBe(true)
    expect(createBotGroupTables(db)).toBe(true)

    const columns = db.prepare('PRAGMA table_info(bot_group_room_latest)').all()
    expect(
      columns.map((column) => ({
        name: column.name,
        type: column.type,
        notnull: column.notnull,
        pk: column.pk
      }))
    ).toEqual([
      { name: 'group_id', type: 'TEXT', notnull: 1, pk: 1 },
      { name: 'room_id', type: 'TEXT', notnull: 1, pk: 2 },
      { name: 'at', type: 'INTEGER', notnull: 1, pk: 0 }
    ])

    for (const table of PRE_EXISTING_TABLES) {
      expect(db.prepare(`PRAGMA table_info(${table})`).all()).toEqual(before[table])
    }
  })

  it('D-02 & D-03: backfills max createdAt per room once when newly created and skips re-backfill on reopen', () => {
    const db = openRawDb()
    db.exec(PRE_EXISTING_SCHEMA_SQL)

    // Group G: Main 2 msgs, Thread T 3 out-of-order msgs, Thread U 0 msgs.
    insertRawMessage(db, 'g-main-1', 'group-g', 100)
    insertRawMessage(db, 'g-main-2', 'group-g', 250)
    insertRawMessage(db, 'g-t-1', 'group-g', 500, 'thread-t')
    insertRawMessage(db, 'g-t-2', 'group-g', 900, 'thread-t')
    insertRawMessage(db, 'g-t-3', 'group-g', 700, 'thread-t')
    // Group H: Main 1 msg.
    insertRawMessage(db, 'h-main-1', 'group-h', 400)

    createBotGroupTables(db)

    expect(readRoomLatestRows(db)).toEqual([
      { group_id: 'group-g', room_id: '', at: 250 },
      { group_id: 'group-g', room_id: 'thread-t', at: 900 },
      { group_id: 'group-h', room_id: '', at: 400 }
    ])

    // D-03: directly insert newer messages and re-run table initialization -> no re-backfill.
    insertRawMessage(db, 'g-t-4', 'group-g', 9999, 'thread-t')
    insertRawMessage(db, 'g-u-1', 'group-g', 8888, 'thread-u')
    createBotGroupTables(db)
    new BotGroupStore(db)

    expect(readRoomLatestRows(db)).toEqual([
      { group_id: 'group-g', room_id: '', at: 250 },
      { group_id: 'group-g', room_id: 'thread-t', at: 900 },
      { group_id: 'group-h', room_id: '', at: 400 }
    ])
  })

  it('D-04: handles empty database creation cleanly', () => {
    const db = openRawDb()
    expect(createBotGroupTables(db)).toBe(true)
    expect(readRoomLatestRows(db)).toEqual([])

    const { db: orchDb } = openRuntime()
    expect(readRoomLatestRows(orchDb.db)).toEqual([])
  })

  it('D-14: backfill query uses bot_group_messages_thread index instead of full table scan', () => {
    const db = openRawDb()
    db.exec(PRE_EXISTING_SCHEMA_SQL)
    db.exec('BEGIN')
    for (let index = 0; index < 2_000; index += 1) {
      const groupId = `group-${index % 10}`
      const threadId = index % 5 === 0 ? undefined : `thread-${index % 5}`
      insertRawMessage(db, `msg-${index}`, groupId, 1_000 + index, threadId)
    }
    db.exec('COMMIT')
    createBotGroupTables(db)

    const explain = () =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${BOT_GROUP_ROOM_LATEST_BACKFILL_SQL}`)
        .all()
        .map((row) => String(row.detail))

    const planBeforeAnalyze = explain()
    expect(
      planBeforeAnalyze.some((line) => line.includes('USING INDEX bot_group_messages_thread'))
    ).toBe(true)
    expect(planBeforeAnalyze.some((line) => line.includes('TEMP B-TREE'))).toBe(false)

    db.exec('ANALYZE')
    const planAfterAnalyze = explain()
    expect(
      planAfterAnalyze.some((line) => line.includes('USING INDEX bot_group_messages_thread'))
    ).toBe(true)
    expect(planAfterAnalyze.some((line) => line.includes('TEMP B-TREE'))).toBe(false)
  })
})

describe('bot_group_room_latest write paths, listing, deletion, and schema', () => {
  it('D-05, D-06 & D-13: owner posts update the target room timestamp and emit groups.changed after commit', async () => {
    vi.useFakeTimers()
    const observedAtChanged: (Record<string, number> | undefined)[] = []
    let storeRef: BotGroupStore | null = null
    const { db, groups, store } = openRuntime(() => {
      observedAtChanged.push(storeRef?.listing().find((g) => g.id === 'group-g')?.roomLatestAt)
    })
    storeRef = store
    store.put(makeGroup('group-g'))

    // D-06: owner posts in Main at t=1000
    vi.setSystemTime(1_000)
    await sendBotGroupMessage(groups, {
      groupId: 'group-g',
      messageId: 'post-main-1',
      revision: 1,
      text: 'Hello main'
    })
    expect(readRoomLatestRows(db.db)).toEqual([{ group_id: 'group-g', room_id: '', at: 1_000 }])
    expect(observedAtChanged.at(-1)).toEqual({ '': 1_000 })

    // D-05: owner posts in Thread T at t=2000 -> Main unchanged, T updated, group latest updated
    vi.setSystemTime(2_000)
    await sendBotGroupMessage(groups, {
      groupId: 'group-g',
      threadId: 'thread-t',
      messageId: 'post-t-1',
      revision: 1,
      text: 'Hello thread T'
    })
    expect(readRoomLatestRows(db.db)).toEqual([
      { group_id: 'group-g', room_id: '', at: 1_000 },
      { group_id: 'group-g', room_id: 'thread-t', at: 2_000 }
    ])
    const listed = store.listing().find((g) => g.id === 'group-g')
    expect(listed?.latest).toMatchObject({ at: 2_000, text: 'Hello thread T', authorName: null })
    expect(listed?.roomLatestAt).toEqual({ '': 1_000, 'thread-t': 2_000 })
    expect(observedAtChanged.at(-1)).toEqual({ '': 1_000, 'thread-t': 2_000 })
  })

  it('D-07 & D-13: member reply records completion time t2 (not start time t1) and emits groups.changed after commit', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const observedAtChanged: (Record<string, number> | undefined)[] = []
    let storeRef: BotGroupStore | null = null
    const { groups, store } = openRuntime(() => {
      observedAtChanged.push(storeRef?.listing().find((g) => g.id === 'group-g')?.roomLatestAt)
    })
    storeRef = store
    store.put(makeGroup('group-g'))

    store.append({
      id: 'post-t-1',
      groupId: 'group-g',
      threadId: 'thread-t',
      author: { kind: 'owner' },
      text: 'Work on this',
      createdAt: 1_000,
      turns: [
        {
          operationId: 'turn-t-1',
          botId: 'bot-0',
          botName: 'Alpha',
          avatar: null,
          agent: 'claude',
          sessionId: SESSION_T
        }
      ]
    })

    const t1 = 1_500
    const t2 = 5_000
    vi.setSystemTime(t2)
    journal.mockResolvedValueOnce({ snapshot: replySnapshot('turn-t-1', t1, t2, 'Finished T') })
    await noteBotGroupMemberReply(groups.runtime, SESSION_T, 'turn-t-1')

    const listed = store.listing().find((g) => g.id === 'group-g')
    expect(listed?.latest).toMatchObject({ at: t2, text: 'Finished T', authorName: 'Alpha' })
    expect(listed?.roomLatestAt).toEqual({ 'thread-t': t2 })
    expect(observedAtChanged).toEqual([{ 'thread-t': t2 }])
  })

  it('D-08: monotonic max keeps 200 when older (100) or equal (200) timestamps arrive on both write paths', async () => {
    vi.useFakeTimers()
    const { db, groups, store } = openRuntime()
    store.put(makeGroup('group-g'))

    // Owner post path on Thread T
    vi.setSystemTime(200)
    await sendBotGroupMessage(groups, {
      groupId: 'group-g',
      threadId: 'thread-t',
      messageId: 'owner-200',
      revision: 1,
      text: 'At 200'
    })
    vi.setSystemTime(100)
    await sendBotGroupMessage(groups, {
      groupId: 'group-g',
      threadId: 'thread-t',
      messageId: 'owner-100',
      revision: 1,
      text: 'At 100'
    })
    vi.setSystemTime(200)
    await sendBotGroupMessage(groups, {
      groupId: 'group-g',
      threadId: 'thread-t',
      messageId: 'owner-200-again',
      revision: 1,
      text: 'At 200 again'
    })

    // Member reply path on Thread U
    const appendReplyTurn = (opId: string, createdAt: number) =>
      store.append({
        id: `msg-${opId}`,
        groupId: 'group-g',
        threadId: 'thread-u',
        author: { kind: 'owner' },
        text: 'Ask U',
        createdAt,
        turns: [
          {
            operationId: opId,
            botId: 'bot-0',
            botName: 'Alpha',
            avatar: null,
            agent: 'claude',
            sessionId: SESSION_U
          }
        ]
      })

    for (const [opId, completedAt] of [
      ['reply-200', 200],
      ['reply-100', 100],
      ['reply-200-again', 200]
    ] as const) {
      appendReplyTurn(opId, 50)
      vi.setSystemTime(completedAt)
      journal.mockResolvedValueOnce({
        snapshot: replySnapshot(opId, 50, completedAt, `Reply ${completedAt}`)
      })
      await noteBotGroupMemberReply(groups.runtime, SESSION_U, opId)
    }

    expect(readRoomLatestRows(db.db)).toEqual([
      { group_id: 'group-g', room_id: 'thread-t', at: 200 },
      { group_id: 'group-g', room_id: 'thread-u', at: 200 }
    ])
  })

  it('D-09: listing shows Thread T newer than Thread U when T reply finishes at 300 after U post at 250', async () => {
    vi.useFakeTimers()
    const { groups, store } = openRuntime()
    store.put(makeGroup('group-g'))

    store.append({
      id: 'post-t-early',
      groupId: 'group-g',
      threadId: 'thread-t',
      author: { kind: 'owner' },
      text: 'Start T',
      createdAt: 100,
      turns: [
        {
          operationId: 'turn-t-300',
          botId: 'bot-0',
          botName: 'Alpha',
          avatar: null,
          agent: 'claude',
          sessionId: SESSION_T
        }
      ]
    })

    vi.setSystemTime(250)
    await sendBotGroupMessage(groups, {
      groupId: 'group-g',
      threadId: 'thread-u',
      messageId: 'post-u-250',
      revision: 1,
      text: 'Post U'
    })

    vi.setSystemTime(300)
    journal.mockResolvedValueOnce({ snapshot: replySnapshot('turn-t-300', 100, 300, 'Reply T') })
    await noteBotGroupMemberReply(groups.runtime, SESSION_T, 'turn-t-300')

    const roomLatestAt = store.listing().find((g) => g.id === 'group-g')?.roomLatestAt
    expect(roomLatestAt?.['thread-t']).toBe(300)
    expect(roomLatestAt?.['thread-u']).toBe(250)
    expect((roomLatestAt?.['thread-t'] ?? 0) > (roomLatestAt?.['thread-u'] ?? 0)).toBe(true)
  })

  it('D-10: deleting group G removes only G rows atomically with bot_group_sidebar', () => {
    const { db, store } = openRuntime()
    store.put(makeGroup('group-g'))
    store.put(makeGroup('group-h', { members: [], threads: [] }))
    store.setSidebarOrder('group-g', 0)
    store.setSidebarOrder('group-h', 1)
    store.setRoomLatest('group-g', undefined, 100)
    store.setRoomLatest('group-g', 'thread-t', 200)
    store.setRoomLatest('group-h', undefined, 300)

    // Simulate failure after bot_group_sidebar and bot_group_room_latest deletes inside deleteBotGroup
    db.db.exec(`CREATE TRIGGER fail_group_delete BEFORE DELETE ON bot_groups
      BEGIN SELECT RAISE(ABORT, 'simulated delete failure'); END;`)
    expect(() => store.deleteGroup('group-g')).toThrow('simulated delete failure')
    db.db.exec('DROP TRIGGER fail_group_delete')

    expect(
      db.db
        .prepare('SELECT group_id FROM bot_group_sidebar ORDER BY group_id')
        .all()
        .map((row) => row.group_id)
    ).toEqual(['group-g', 'group-h'])
    expect(readRoomLatestRows(db.db)).toEqual([
      { group_id: 'group-g', room_id: '', at: 100 },
      { group_id: 'group-g', room_id: 'thread-t', at: 200 },
      { group_id: 'group-h', room_id: '', at: 300 }
    ])

    store.deleteGroup('group-g')
    expect(
      db.db
        .prepare('SELECT group_id FROM bot_group_sidebar ORDER BY group_id')
        .all()
        .map((row) => row.group_id)
    ).toEqual(['group-h'])
    expect(readRoomLatestRows(db.db)).toEqual([{ group_id: 'group-h', room_id: '', at: 300 }])
  })

  it('D-11: listBotGroupListing attaches roomLatestAt without persisting it into stored group JSON', () => {
    const { db, store } = openRuntime()
    store.put(makeGroup('group-g'))
    store.put(makeGroup('group-empty', { members: [], threads: [] }))
    store.setRoomLatest('group-g', undefined, 111)
    store.setRoomLatest('group-g', 'thread-t', 222)

    const listing = store.listing()
    const groupG = listing.find((g) => g.id === 'group-g')!
    const groupEmpty = listing.find((g) => g.id === 'group-empty')!

    expect(groupG.roomLatestAt).toEqual({ '': 111, 'thread-t': 222 })
    expect(groupEmpty.roomLatestAt).toBeUndefined()

    // Stored record JSON must never contain roomLatestAt, even if a listed group is passed back to put().
    store.put(groupG)
    const rawRecord = db.db.prepare('SELECT record FROM bot_groups WHERE id = ?').get('group-g')
    expect(JSON.parse(String(rawRecord?.record))).not.toHaveProperty('roomLatestAt')
  })

  it('D-12: BotGroupSchema accepts payloads both with and without roomLatestAt', () => {
    const withoutField = makeGroup('group-schema')
    const parsedWithout = BotGroupSchema.parse(withoutField)
    expect(parsedWithout.roomLatestAt).toBeUndefined()

    const withField = { ...withoutField, roomLatestAt: { '': 100, 'thread-t': 250 } }
    const parsedWith = BotGroupSchema.parse(withField)
    expect(parsedWith.roomLatestAt).toEqual({ '': 100, 'thread-t': 250 })
  })

  it('advances roomLatestAt and emits groups.changed only for newly accepted non-quiet remote answers', () => {
    const changedGroups: (readonly string[] | undefined)[] = []
    const { db, groups, store } = openRuntime((groupIds) => {
      changedGroups.push(groupIds)
    })
    const remoteMember = {
      environmentId: 'env-remote',
      botId: 'bot-remote',
      chatSessionId: '55555555-5555-4555-8555-555555555555',
      computer: 'Peer Box',
      joinedAfter: 0,
      name: 'PeerBot',
      avatar: null,
      agent: 'claude' as const
    }
    store.put(makeGroup('group-g', { remoteMembers: [remoteMember] }))
    store.setRoomLatest('group-g', 'thread-t', 1_000)

    const address = botGroupRoomMailAddress('group-g')
    const conversation = db.openHomePeerMailConversation({
      environmentId: remoteMember.environmentId,
      peerFingerprint: 'fp-peer',
      localParty: address,
      localPaneKey: null
    })
    const appendAsk = (id: string, requestId: string) =>
      store.append({
        id,
        groupId: 'group-g',
        threadId: 'thread-t',
        author: { kind: 'owner' },
        text: `@PeerBot ${requestId}`,
        createdAt: 1_000,
        turns: [],
        remoteAsks: [{ ...remoteMember, requestId, state: 'sent' }]
      })
    const insertMail = (
      requestId: string,
      body: string,
      sqliteUtcCreatedAt: string,
      isAnswer: boolean
    ) => {
      db.insertPeerMailMessage({
        conversationId: conversation.conversation_id,
        remoteParty: 'orca_session_id:peer-bot',
        message: {
          id: `mail_${requestId}`,
          from: 'PeerBot on Peer Box',
          to: address,
          subject: 'Re: question',
          body,
          threadId: requestId,
          ...(isAnswer
            ? { payload: JSON.stringify({ requestId, botAnswer: { answers: 'question' } }) }
            : {})
        }
      })
      db.db
        .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
        .run(sqliteUtcCreatedAt, `mail_${requestId}`)
    }

    // Notice and quiet (NO_REPLY) answers must NOT advance roomLatestAt or emit groups.changed.
    const noticePost = appendAsk('post-notice', 'req-notice')
    const quietPost = appendAsk('post-quiet', 'req-quiet')
    insertMail('req-notice', 'Bot is paused', '2026-06-15 12:00:00', false)
    insertMail('req-quiet', 'NO_REPLY', '2026-06-15 12:01:00', true)

    collectRemoteAnswers(groups, [noticePost, quietPost])
    expect(store.listing().find((g) => g.id === 'group-g')?.roomLatestAt).toEqual({
      'thread-t': 1_000
    })
    expect(changedGroups).toEqual([])

    // A newly accepted non-quiet remote answer advances roomLatestAt to its parsed UTC timestamp and notifies.
    const answerPost = appendAsk('post-answer', 'req-answer')
    insertMail('req-answer', 'Build is green.', '2026-06-15 12:05:30', true)
    const expectedAt = Date.UTC(2026, 5, 15, 12, 5, 30)

    const merged = collectRemoteAnswers(groups, [answerPost])
    expect(store.listing().find((g) => g.id === 'group-g')?.roomLatestAt).toEqual({
      'thread-t': expectedAt
    })
    expect(changedGroups).toEqual([['group-g']])

    // Re-reading an already-accepted answer must NOT advance roomLatestAt or emit again.
    changedGroups.length = 0
    db.db
      .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run('2026-06-15 13:00:00', 'mail_req-answer')
    collectRemoteAnswers(groups, merged)
    expect(store.listing().find((g) => g.id === 'group-g')?.roomLatestAt).toEqual({
      'thread-t': expectedAt
    })
    expect(changedGroups).toEqual([])
  })
})
