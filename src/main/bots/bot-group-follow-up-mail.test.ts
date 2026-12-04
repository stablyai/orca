import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import SyncDatabase from '../sqlite/sync-database'
import { mailRoot } from './bot-group-mail-root'
import { narrowGroupMailBatch, reserveGroupMailTurn } from './bot-group-peer-requests'
import { startsBotGroupRequest } from '../../shared/bots/bot-group-schema'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { resumeBotGroupReplies } from './bot-group-latest'

const { journal } = vi.hoisted(() => ({ journal: vi.fn() }))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent: async () => true })
  })
}))

const SESSION = 'bot-group-member-scout'
const report = (dispatchId: string) => ({
  id: `msg-${dispatchId}`,
  thread_id: null,
  from_handle: `dispatch:${dispatchId}`
})

const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

let directory: string
let db: OrchestrationDb
let roomDb: SyncDatabase
let runId: string

function open() {
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  roomDb = new SyncDatabase(join(directory, 'rooms.db'))
  const store = new BotGroupStore(roomDb)
  const bots = {
    list: () => [
      { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
      { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
    ]
  }
  const runtime = { getOrchestrationDb: () => db, bots }
  const groupHost = {
    store,
    runtime,
    changed: () => {},
    queues: new Map(),
    deliveries: new Set()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these flows use only the store, queue, delivery set and runtime mock above.
  const groups = groupHost as unknown as BotGroupRuntime
  return { store, groups }
}

function start(followUpOf?: string): string {
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'w',
    taskRunId: runId,
    startOptions: {},
    ...(followUpOf ? { followUpOf } : {})
  }).dispatch.id
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-room-follow-up-'))
})
afterEach(() => {
  db.close()
  roomDb.close()
  rmSync(directory, { recursive: true, force: true })
})

/** Scout's room, where a human post's turn `op-1` started worker `first`. */
function room() {
  const { store, groups } = open()
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: SESSION }],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  store.append({
    id: 'post-1',
    groupId: group.id,
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: [{ ...TURN, operationId: 'op-1' }]
  })
  runId = db.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const first = start()
  store.bindWorker(first, 'op-1')
  return { groups, first }
}

describe("a room worker's follow-up reports", () => {
  it('finishes a saved reply handoff exactly once after reopening without detached replies', async () => {
    const { groups } = room()
    const { store } = groups
    const group = store.get('room-1')
    store.put({
      ...group,
      members: [...group.members, { botId: 'bot-1', sessionId: 'bot-group-member-writer' }]
    })
    const root = store.message('post-1')!
    store.update({ ...root, turns: [{ ...root.turns[0], reply: 'Started' }] })
    store.append({
      id: 'mail:report',
      groupId: group.id,
      rootRequestId: root.id,
      rootSequence: root.sequence,
      author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
      text: 'Worker done',
      createdAt: 5,
      mailFollowUp: true,
      turns: [{ ...TURN, operationId: 'op-report', mailbox: true }]
    })
    roomDb.exec(`CREATE TABLE bot_group_reply_intents (
      reply_order INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      group_id TEXT NOT NULL, thread_id TEXT, after_sequence INTEGER NOT NULL, ended_at INTEGER NOT NULL,
      UNIQUE(session_id, turn_id));`)
    roomDb
      .prepare('INSERT INTO bot_group_reply_intents VALUES (?, ?, ?, ?, NULL, ?, ?)')
      .run(100, SESSION, 'turn', group.id, 2, 20)
    const items: AgentJournalRenderItem[] = [
      {
        itemId: 'turn',
        revision: 1,
        sequence: 1,
        observedAt: 20,
        body: {
          kind: 'turn',
          turnId: 'turn',
          state: 'completed',
          userItemId: 'report',
          startedAt: 5,
          completedAt: 20,
          outcome: 'success'
        }
      },
      {
        itemId: 'report',
        revision: 1,
        sequence: 2,
        observedAt: 5,
        turnScope: { kind: 'turn', turnItemId: 'turn' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Worker done' }] }
      },
      {
        itemId: 'reply',
        revision: 1,
        sequence: 3,
        observedAt: 20,
        turnScope: { kind: 'turn', turnItemId: 'turn' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: '@Writer finish' }]
        }
      }
    ]
    journal.mockResolvedValueOnce({
      snapshot: {
        items,
        submissions: [
          { clientMessageId: 'op-report', providerItemId: 'report', dispatchState: 'accepted' }
        ]
      }
    })
    db.close()
    roomDb.close()
    const { groups: reopened } = open()
    await resumeBotGroupReplies(reopened, () => true)
    await resumeBotGroupReplies(reopened, () => true)

    const handoffs = reopened.store.messages(group.id).filter((message) => message.mentioned)
    expect(handoffs.map((message) => message.turns[0]?.botId)).toEqual(['bot-1'])
    expect(reopened.store.pendingReplyIntents(0)).toEqual([])
  })

  it('wake the member that started the worker, down the whole follow-up chain', () => {
    const { groups, first } = room()
    const second = start(first)
    const third = start(second)
    for (const id of [first, second, third]) {
      expect(narrowGroupMailBatch(groups, SESSION, [report(id)]).messages).toEqual([report(id)])
    }
  })

  it('still wake it after a restart, from the stored lineage', () => {
    const { first } = room()
    const third = start(start(first))
    db.close()
    roomDb.close()
    const { groups } = open()
    expect(narrowGroupMailBatch(groups, SESSION, [report(third)]).messages).toEqual([report(third)])
  })

  it('serve the later request when a follow-up was started by a later turn', () => {
    const { groups, first } = room()
    groups.store.append({
      id: 'post-2',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'And the notes',
      createdAt: 1,
      turns: [{ ...TURN, operationId: 'op-2' }]
    })
    const second = start(first)
    groups.store.bindWorker(second, 'op-2')
    const member = groups.store.memberOf(SESSION)!.member
    expect(mailRoot(groups, 'room-1', member, report(start(second)))?.rootRequestId).toBe('post-2')
  })

  it('hold mail from a worker no room turn started, saying so once', () => {
    const { groups } = room()
    const stray = start()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (let pass = 0; pass < 3; pass++) {
      expect(narrowGroupMailBatch(groups, SESSION, [report(stray)])).toEqual({
        messages: [],
        ended: []
      })
    }
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('wake the member after a Stop, as a request of their own, as the own chat does', () => {
    const { groups, first } = room()
    const stop = (throughLine = 'post-1') => {
      const group = groups.store.get('room-1')
      const through = groups.store.message(throughLine)!.sequence
      groups.store.put({
        ...group,
        members: group.members.map((member) => ({ ...member, stoppedThroughSequence: through }))
      })
    }
    stop()
    const later = report(start(first))
    expect(narrowGroupMailBatch(groups, SESSION, [later])).toEqual({ messages: [later], ended: [] })
    const member = groups.store.memberOf(SESSION)!.member
    expect(mailRoot(groups, 'room-1', member, later)?.rootRequestId).toBe(`reports:${SESSION}`)
    // A report already queued on a line when the Stop came is that line's request, which it ended.
    const queued = report(first)
    groups.store.append({
      id: `mail:${SESSION}:${queued.id}`,
      groupId: 'room-1',
      author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
      text: 'Scout followed up',
      createdAt: 2,
      turns: [{ ...TURN, operationId: 'op-mail' }]
    })
    stop(`mail:${SESSION}:${queued.id}`)
    expect(narrowGroupMailBatch(groups, SESSION, [queued])).toEqual({
      messages: [],
      ended: [queued.id]
    })
  })

  it('after a Stop, start a request of their own that hand-offs and peer asks can serve', () => {
    const { groups, first } = room()
    const group = groups.store.get('room-1')
    const through = groups.store.message('post-1')!.sequence
    groups.store.put({
      ...group,
      members: [{ ...group.members[0]!, stoppedThroughSequence: through }]
    })
    const mail = db.insertMessage({
      runId,
      from: `dispatch:${start(first)}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'done after stop',
      type: 'worker_done'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      operationId: 'op-report',
      body: {
        from: { orchestration: { message: 'mail-notice', messages: [{ messageId: mail.id }] } }
      }
    } as never)
    const line = groups.store.operationMessage('op-report')!
    expect(line).toMatchObject({ fromReports: true })
    expect(line.rootRequestId).toBeUndefined()
    expect(startsBotGroupRequest(line)).toBe(true)
  })

  it("leave a bot's own chat mail untouched", () => {
    const { groups } = room()
    const mail = report(start())
    expect(narrowGroupMailBatch(groups, 'bot-chat-scout', [mail]).messages).toEqual([mail])
  })

  it('delivers a cross-machine peer reply bound to the originating room turn and survives Stop', () => {
    const { groups } = room()
    const group = groups.store.get('room-1')
    groups.store.put({
      ...group,
      members: [...group.members, { botId: 'bot-1', sessionId: 'bot-group-member-writer' }]
    })
    const conversation = db.openHomePeerMailConversation({
      environmentId: 'env_remote',
      peerFingerprint: 'fp-remote',
      localParty: `orca_session_id:${SESSION}`,
      localPaneKey: null
    })
    groups.store.bindPeerMail('msg_ask_1', 'op-1')
    const { message: reply } = db.insertPeerMailMessage({
      conversationId: conversation.conversation_id,
      remoteParty: 'orca_session_id:remote-bot',
      message: {
        id: 'msg_reply_1',
        from: 'RemoteBot on Mac mini',
        to: `orca_session_id:${SESSION}`,
        subject: 'Re: Spec',
        body: 'Here is the spec.',
        threadId: 'thread-spec',
        replyTo: 'msg_ask_1'
      }
    })
    expect(reply).toBeDefined()
    expect(narrowGroupMailBatch(groups, SESSION, [reply!]).messages).toEqual([reply])
    const member = groups.store.memberOf(SESSION)!.member
    expect(mailRoot(groups, 'room-1', member, reply!)?.rootRequestId).toBe('post-1')
    // Another member in the same group never receives Scout's cross-machine reply.
    expect(narrowGroupMailBatch(groups, 'bot-group-member-writer', [reply!]).messages).toEqual([])

    // Stopping the room ends the local turn, not the remote bot: its late reply still wakes Scout.
    const through = groups.store.message('post-1')!.sequence
    groups.store.put({
      ...groups.store.get('room-1'),
      members: groups.store
        .get('room-1')
        .members.map((entry) =>
          entry.sessionId === SESSION ? { ...entry, stoppedThroughSequence: through } : entry
        )
    })
    const stoppedMember = groups.store.memberOf(SESSION)!.member
    expect(narrowGroupMailBatch(groups, SESSION, [reply!]).messages).toEqual([reply])
    expect(mailRoot(groups, 'room-1', stoppedMember, reply!)?.rootRequestId).toBe(
      `reports:${SESSION}`
    )
  })
})
