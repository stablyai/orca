import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as Timers from 'node:timers/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type BotGroupTranscript
} from '../../shared/bots/bot-group-transcript'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { limitRuntimeRpcReplySize } from '../runtime/rpc/server/runtime-rpc-reply-size-limit'
import { mailRoot } from './bot-group-mail-root'
import { narrowGroupMailBatch, reserveGroupMailTurn } from './bot-group-peer-requests'
import { startsBotGroupRequest } from '../../shared/bots/bot-group-schema'
import { runtimeBotGroups } from './bot-group-runtime'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'

const { journal, retryDelay } = vi.hoisted(() => ({ journal: vi.fn(), retryDelay: vi.fn() }))
vi.mock('node:timers/promises', async (load) => {
  const timers = await load<typeof Timers>()
  return {
    ...timers,
    setTimeout: (ms: number, value: undefined, options: { ref: boolean }) =>
      retryDelay() ?? timers.setTimeout(ms, value, options)
  }
})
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
let runId: string

function open() {
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const bots = {
    assertEnabled: () => {},
    list: () => [
      { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
      { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
    ]
  }
  const runtime = { getOrchestrationDb: () => db, bots, notifyBotGroupsChanged: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads and recovery only use the runtime ports above.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { store: groups.store, groups }
}

function readRoom(runtime: OrcaRuntimeService, options: Record<string, unknown> = {}) {
  const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
  return rpc.handler(rpc.params.parse({ groupId: 'room-1', ...options }), {
    runtime,
    caller: { kind: 'paired-device', deviceId: 'phone' },
    clientKind: 'mobile'
  })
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
  retryDelay.mockReset()
  db.close()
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

function appendReply(
  store: ReturnType<typeof open>['store'],
  number: number,
  frozenText?: string
): BotGroupMessage {
  return store.append({
    id: `mail:follow-up-${number}`,
    groupId: 'room-1',
    author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
    text: 'Worker finished',
    createdAt: number,
    mailFollowUp: true,
    turns: [
      {
        ...TURN,
        operationId: `follow-up-${number}`,
        reply: `Finished ${number}`,
        ...(frozenText === undefined
          ? {}
          : {
              frozenItems: [
                {
                  itemId: `result-${number}`,
                  revision: 1,
                  sequence: 1,
                  observedAt: number,
                  body: {
                    kind: 'message' as const,
                    role: 'assistant' as const,
                    blocks: [{ type: 'text' as const, text: frozenText }]
                  }
                }
              ]
            })
      }
    ]
  })
}

describe("a room worker's follow-up reports", () => {
  it('keeps a completion that arrives while the earlier page snapshot is in flight', async () => {
    const { groups } = room()
    const wake = appendReply(groups.store, 1)
    groups.store.update({ ...wake, turns: [{ ...wake.turns[0]!, reply: undefined }] })
    for (let index = 0; index < 40; index += 1) {
      groups.store.append({
        id: `new-${index}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: 'A later post',
        createdAt: index + 2,
        turns: []
      })
    }
    const read = (query: Record<string, unknown>) => readRoom(groups.runtime, query)
    const current = await readBotGroupTranscript(read, null)
    const boundary = current.messages[0]!.sequence
    const snapshot = await read({ beforeSequence: boundary, includeReplies: true })
    groups.store.roomReplies.postBotGroupReply(
      wake,
      { after: wake.sequence, reply: 16 },
      'Finished 1'
    )
    groups.store.update(wake)
    const recent = await readBotGroupTranscript(read, current)
    const earlier = await readBotGroupTranscript(() => Promise.resolve(snapshot), null, boundary)
    const actions = [
      { kind: 'recent', page: recent },
      { kind: 'earlier', page: earlier }
    ] as const
    for (const [first, second] of [actions, [actions[1], actions[0]]] as const) {
      const merged = reduceBotGroupTranscript(reduceBotGroupTranscript(current, first), second)!
      expect(merged.replyCursor).toBe(1)
      expect(botGroupRoomTimeline(merged.messages, merged.replies)[2]).toMatchObject({
        detached: true,
        turns: [{ operationId: 'follow-up-1', reply: 'Finished 1' }]
      })
    }
  })

  it('keeps new wake rows ahead of the recovery cursor after settling the previous wake', () => {
    let { store } = room().groups
    const appendWake = (id: string) =>
      store.append({
        id: `mail:${id}`,
        groupId: 'room-1',
        author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
        text: 'Worker done',
        createdAt: 5,
        mailFollowUp: true,
        turns: [{ ...TURN, operationId: id, mailbox: true }]
      })
    const first = appendWake('first')
    db.db.exec(`DROP TABLE bot_group_mail_reply_wakes;
      CREATE TABLE bot_group_mail_reply_wakes (message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL);
      INSERT INTO bot_group_mail_reply_wakes VALUES ('mail:first', '${SESSION}');`)
    db.close()
    store = open().store
    const [read] = store.pendingReplyIntents(0, true)
    store.update({ ...first, turns: [{ ...first.turns[0]!, reply: 'Finished first' }] })
    appendWake('second')
    expect(store.pendingReplyIntents(read!.reply, true)).toMatchObject([{ turnId: 'wake:second' }])
  })

  it('uses the latest eligible posting sequence after a backward clock step', async () => {
    const { store } = room().groups
    for (const createdAt of [20, 10, 40]) {
      store.append({
        id: `p-${createdAt}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: 'A post',
        createdAt,
        turns: []
      })
    }
    const anchor = (at: number) =>
      store.roomReplies.findBotGroupReplyAnchor('room-1', undefined, at, () => true)
    expect(await anchor(30)).toBe(3)
    expect(await anchor(15)).toBe(3)
    expect(await anchor(5)).toBe(1)
  })

  it('orders equal-timestamp replies by their durable reservation in the timeline and sidebar', async () => {
    const { groups } = room()
    const { store } = groups
    const first = appendReply(store, 1)
    const second = appendReply(store, 2)
    const order = { after: second.sequence, reply: 10 }
    store.roomReplies.postBotGroupReply(second, { ...order, tie: 2 })
    store.roomReplies.postBotGroupReply(first, { ...order, tie: 1 })
    expect(
      store.setLatest(
        'room-1',
        { authorName: 'Scout', text: 'First', at: 10 },
        { ...order, tie: 1 }
      )
    ).toBe(true)
    expect(
      store.setLatest(
        'room-1',
        { authorName: 'Scout', text: 'Second', at: 10 },
        { ...order, tie: 2 }
      )
    ).toBe(true)
    expect(
      store.setLatest(
        'room-1',
        { authorName: 'Scout', text: 'First', at: 10 },
        { ...order, tie: 1 }
      )
    ).toBe(false)
    const page = await readBotGroupTranscript((query) => readRoom(groups.runtime, query), null)
    const timeline = botGroupRoomTimeline(page.messages, page.replies)
    expect(timeline.filter((row) => row.detached).map((row) => row.turns[0]?.reply)).toEqual([
      'Finished 1',
      'Finished 2'
    ])
  })

  it('drops duplicate earlier loads and stops continuation when the room closes', async () => {
    const { groups } = room()
    const wake = appendReply(groups.store, 1)
    const recent = await readRoom(groups.runtime, { includeReplies: true })
    const started = Promise.withResolvers<void>()
    const batch = Promise.withResolvers<BotGroupTranscript>()
    const ranges: unknown[] = []
    const applied: BotGroupTranscript[] = []
    let open = true
    const readEarlier = earlierBotGroupPage(
      async (query) => {
        if (query.replyRange) {
          ranges.push(query.replyRange)
          started.resolve()
          return batch.promise
        }
        return { ...recent, messages: [wake], replyCursor: 2 }
      },
      (action) => {
        if (action.kind === 'earlier') {
          applied.push(action.page)
        }
      },
      (error) => {
        throw new Error(error)
      },
      () => open
    )
    const current = { ...recent, hasEarlier: true }
    const first = readEarlier(current)
    await started.promise
    await readEarlier(current)
    open = false
    batch.resolve({ ...recent, messages: [], nextReply: { anchor: wake.sequence, id: 1 } })
    await first
    expect(ranges).toHaveLength(1)
    expect(applied).toEqual([])
  })

  it('emits an exact-budget reply on its own page and advances to the next reply', async () => {
    const { groups } = room()
    const rows = [0, 1, 2].map((number) => appendReply(groups.store, number))
    const sample = { ...rows[1]!.turns[0]!, avatar: '', workerDispatchIds: [] }
    const order = { after: 1, reply: 2 }
    const used = Buffer.byteLength(JSON.stringify({ order, turn: sample })) + 1
    const avatar = 'a'.repeat(512 * 1024 - Buffer.byteLength(',"replies":[]') - used)
    groups.store.update({ ...rows[1]!, turns: [{ ...rows[1]!.turns[0]!, avatar }] })
    for (const [index, row] of rows.entries()) {
      groups.store.roomReplies.postBotGroupReply(groups.store.message(row.id)!, {
        after: 1,
        reply: index + 1
      })
    }
    const ids: number[] = []
    const page = await readBotGroupTranscript(async (query) => {
      expect(ids.length).toBeLessThan(4)
      const result = await readRoom(groups.runtime, query)
      if (result.nextReply) {
        ids.push(result.nextReply.id)
      }
      return result
    }, null)
    expect(ids).toEqual([1, 2])
    expect(page.replies?.map(({ order }) => order.reply)).toEqual([1, 2, 3])
    expect(page.replies?.[1]?.turn.avatar?.length).toBe(avatar.length)
  })

  it('skips all detached SQL for legacy readers and caps the first opted-in page', async () => {
    const { groups } = room()
    const store = groups.store
    const wakes = Array.from({ length: 45 }, (_, index) => appendReply(store, index))
    let anchor = 0
    for (let index = 0; index < 40; index += 1) {
      anchor = store.append({
        id: `post-${index + 2}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: `Post ${index + 2}`,
        createdAt: 100 + index,
        turns: []
      }).sequence
    }
    for (const wake of wakes) {
      store.roomReplies.postBotGroupReply(wake, { after: anchor, reply: wake.sequence })
    }
    const sql = vi.spyOn(db.db, 'prepare')
    const legacy = await readRoom(groups.runtime)
    const unnegotiated = await readRoom(groups.runtime, {
      replyRange: { first: anchor, last: anchor, afterId: 0, throughId: 45 }
    })
    expect(legacy).toEqual(unnegotiated)
    expect(legacy.replies).toBeUndefined()
    expect(legacy.replyCursor).toBeUndefined()
    expect(
      sql.mock.calls.filter(([query]) => query.includes('bot_group_posted_replies'))
    ).toHaveLength(0)
    sql.mockRestore()

    const batches: BotGroupTranscript[] = []
    const page = await readBotGroupTranscript(async (query) => {
      const result = await readRoom(groups.runtime, query)
      if (query.replyRange) {
        batches.push(result)
      }
      return result
    }, null)
    expect(batches.map((batch) => batch.replies?.length)).toEqual([40, 5])
    expect(page.replies?.map(({ turn }) => turn.operationId)).toEqual(
      wakes.map((wake) => wake.turns[0]!.operationId)
    )
    const timeline = botGroupRoomTimeline(page.messages, page.replies)
    expect(timeline.at(-41)).toMatchObject({ detached: true })
    expect(timeline.flatMap((message) => message.turns).map((turn) => turn.operationId)).toEqual(
      wakes.map((wake) => wake.turns[0]!.operationId)
    )
  })

  it('keeps a detached batch with oversized frozen journals below the relay reply limit', async () => {
    const { groups } = room()
    const store = groups.store
    const wakes = Array.from({ length: 39 }, (_, index) =>
      appendReply(store, index, '🦦'.repeat(6_000))
    )
    const giant = appendReply(store, 39, '🦦'.repeat(1_100_000))
    const answered = { ...giant, turns: [{ ...giant.turns[0]!, answer: '字'.repeat(180_000) }] }
    store.update(answered)
    wakes.push(answered)
    let anchor = 0
    for (let index = 0; index < 40; index += 1) {
      anchor = store.append({
        id: `post-${index + 2}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: '字'.repeat(27_000),
        createdAt: 100 + index,
        turns: []
      }).sequence
    }
    for (const wake of wakes) {
      store.roomReplies.postBotGroupReply(wake, { after: anchor, reply: wake.sequence })
    }
    store.put({ ...store.get('room-1'), members: [] })
    const batches: BotGroupTranscript[] = []
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
    const result = await readBotGroupTranscript(async (query) => {
      const response = await readRoom(groups.runtime, query)
      if (query.replyRange) {
        batches.push(response)
      } else {
        expect(bytes(response)).toBeGreaterThan(3 * 1024 * 1024)
      }
      const envelope = JSON.stringify({
        id: 'rpc-1',
        ok: true,
        result: response,
        _meta: { runtimeId: 'host' }
      })
      const sent: string[] = []
      limitRuntimeRpcReplySize(
        'rpc-1',
        (message) => sent.push(message),
        () => {
          throw new Error('reply_too_large')
        }
      )(envelope)
      expect(sent).toEqual([envelope])
      return response
    }, null)
    expect(batches.length).toBeGreaterThan(1)
    expect(result.replies).toHaveLength(40)
    for (const page of batches) {
      expect(page.replies!.length).toBeLessThanOrEqual(40)
      expect(bytes(page.replies)).toBeLessThan(512 * 1024)
    }
    expect(result.replies!.some(({ turn }) => turn.frozenItems?.length === 1)).toBe(true)
    const biggest = result.replies!.at(-1)!.turn
    expect(biggest).toMatchObject({
      operationId: 'follow-up-39',
      reply: 'Finished 39',
      answer: '字'.repeat(16_000),
      revoked: true
    })
    expect(biggest.frozenItems).toBeUndefined()
  })

  it.each([
    'journal failure',
    'missed completion callback',
    'startup journal failure',
    'crash after placement',
    'wake reservation failure',
    'intent read failure with concurrent wake request'
  ])(
    'recovers a finished follow-up in posting order and hands it off once after a %s',
    async (failure) => {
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
      if (failure === 'journal failure') {
        journal
          .mockRejectedValueOnce(new Error('journal closed'))
          .mockRejectedValueOnce(new Error('journal closed'))
        await expect(noteBotGroupMemberReply(groups.runtime, SESSION, 'turn')).rejects.toThrow(
          'journal closed'
        )
        expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'turn', after: 2 }])
      } else {
        expect(store.pendingReplyIntents(0)).toEqual([])
      }
      store.append({
        id: 'later-post',
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'Posted while the journal was unavailable',
        createdAt: 21,
        turns: []
      })
      const snapshot = {
        items,
        submissions: [
          { clientMessageId: 'op-report', providerItemId: 'report', dispatchState: 'accepted' }
        ]
      }
      db.close()
      let { groups: reopened } = open()
      if (failure === 'startup journal failure') {
        const attempted = Promise.withResolvers<void>()
        journal.mockRejectedValueOnce(new Error('closed')).mockImplementationOnce(() => {
          attempted.resolve()
          throw new Error('closed')
        })
        const owner = { live: true }
        const draining = resumeBotGroupReplies(reopened, () => owner.live)
        await attempted.promise
        owner.live = false
        await draining
        expect(reopened.store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'wake:op-report' }])
        db.close()
        reopened = open().groups
        journal.mockResolvedValueOnce({ snapshot })
        await resumeBotGroupReplies(reopened, () => true, false)
      } else if (
        failure.endsWith('reservation failure') ||
        failure.includes('concurrent wake request')
      ) {
        const reserveFailed = failure === 'wake reservation failure'
        const backingOff = Promise.withResolvers<void>()
        const retry = Promise.withResolvers<void>()
        retryDelay.mockImplementationOnce(() => {
          backingOff.resolve()
          return retry.promise
        })
        if (reserveFailed) {
          vi.spyOn(reopened.store, 'reserveReplyIntent').mockImplementationOnce(() => {
            throw new Error('database is busy')
          })
        } else {
          vi.spyOn(reopened.store, 'pendingReplyIntents').mockImplementationOnce(() => {
            throw new Error('database is busy')
          })
        }
        const drain = resumeBotGroupReplies(reopened, () => true, reserveFailed)
        await backingOff.promise
        expect(reopened.store.pendingReplyIntents(0, true)).toMatchObject([
          { turnId: 'wake:op-report' }
        ])
        if (!reserveFailed) {
          await resumeBotGroupReplies(reopened, () => true)
        }
        journal.mockResolvedValueOnce({ snapshot })
        retry.resolve()
        await drain
        expect(
          reopened.store.messages(group.id).filter((message) => message.mentioned)
        ).toHaveLength(1)
      } else if (failure === 'crash after placement') {
        const owner = { live: true }
        vi.spyOn(reopened, 'changed').mockImplementationOnce(() => {
          owner.live = false
          throw new Error('Interrupted after posting the reply')
        })
        journal.mockResolvedValueOnce({ snapshot })
        await resumeBotGroupReplies(reopened, () => owner.live)
        expect(reopened.store.pendingReplyIntents(0)).toMatchObject([
          { turnId: 'turn', endedAt: 20 }
        ])
        expect(reopened.store.pendingReplyIntents(0, true)).toEqual([])
        expect(reopened.store.messages(group.id).filter((message) => message.mentioned)).toEqual([])
        db.close()
        reopened = open().groups
        journal.mockImplementationOnce(async (query) => {
          expect(query).toMatchObject({ turnIds: ['turn'] })
          return { snapshot }
        })
        await resumeBotGroupReplies(reopened, () => true, false)
      } else {
        journal.mockResolvedValueOnce({ snapshot })
      }
      await resumeBotGroupReplies(reopened, () => true)
      await resumeBotGroupReplies(reopened, () => true)

      const handoffs = reopened.store.messages(group.id).filter((message) => message.mentioned)
      expect(handoffs.map((message) => message.turns[0]?.botId)).toEqual(['bot-1'])
      expect(reopened.store.pendingReplyIntents(0)).toEqual([])
      const page = await readBotGroupTranscript((query) => readRoom(reopened.runtime, query), null)
      const timeline = botGroupRoomTimeline(page.messages, page.replies)
      expect(timeline.find((row) => row.detached)?.turns[0]?.reply).toBe('@Writer finish')
      expect(timeline.map((row) => (row.detached ? row.turns[0]?.operationId : row.id))).toEqual([
        'post-1',
        'mail:report',
        'op-report',
        handoffs[0]?.id,
        'later-post'
      ])
    }
  )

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

describe("a bot's request from its other chats to its own room seat", () => {
  const request = (fromBotId: string) => {
    const record = { fromBotId, fromBotName: fromBotId, toBotId: 'bot-0' }
    const admitted = db.admitBotRequest({
      rootKey: `send:${fromBotId}`,
      fromBotId,
      toBotId: 'bot-0',
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify({ ...record, purpose: 'handoff' }),
      message: {
        from: 'orca_session_id:home',
        to: `orca_session_id:${SESSION}`,
        subject: 'Notes are in',
        type: 'handoff',
        runId
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`not admitted: ${admitted.kind}`)
    }
    return admitted.message.id
  }
  const reserve = (groups: BotGroupRuntime, messageId: string, operationId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      operationId,
      body: { from: { orchestration: { message: 'mail-notice', messages: [{ messageId }] } } }
    } as never)

  it("starts a request of its own, authored by the bot, never the owner; another bot's is refused", () => {
    const { groups } = room()
    reserve(groups, request('bot-0'), 'op-chat')
    const line = groups.store.operationMessage('op-chat')!
    expect(line).toMatchObject({
      author: { kind: 'bot', id: 'bot-0' },
      fromChat: true,
      text: expect.stringMatching(/ followed up from another of its chats: Notes are in$/)
    })
    expect(startsBotGroupRequest(line)).toBe(true)
    expect(() => reserve(groups, request('bot-1'), 'op-other')).toThrow(
      'This mail is outside the active group request; it was not delivered.'
    )
  })
})
