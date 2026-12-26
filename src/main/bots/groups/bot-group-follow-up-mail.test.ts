import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as Timers from 'node:timers/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { readBotGroupTranscript } from '../../../shared/bots/groups/bot-group-transcript'
import { botGroupRoomTimeline } from '../../../shared/bots/groups/bot-group-room-order'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { narrowGroupMailBatch } from './bot-group-peer-requests'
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
vi.mock('../hosts/bot-structured-host', async (load) => ({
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
  return db.workerStarts.createStartingWorkerDispatch({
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
  runId = db.runs.createRun({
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
})
