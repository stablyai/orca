import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as Timers from 'node:timers/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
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
    departures: NO_MOVING_BOTS,
    assertEnabled: () => {},
    list: () => [
      { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
      { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
    ]
  }
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: bots
      },
      orchestration: { getOrchestrationDb: () => db },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads and recovery only use the runtime ports above.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { store: groups.store, groups }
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
  journal.mockReset()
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
    'crash before the hand-off',
    'busy database'
  ])('recovers a finished follow-up and hands it off once after a %s', async (failure) => {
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
      turns: [{ ...TURN, operationId: 'op-report', mailbox: true, placed: true }]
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
    journal.mockResolvedValue({ snapshot })
    if (failure === 'startup journal failure') {
      journal.mockRejectedValueOnce(new Error('closed'))
      retryDelay.mockReturnValue(Promise.resolve())
    } else if (failure === 'busy database') {
      vi.spyOn(reopened.store, 'reserveReplyIntent').mockImplementationOnce(() => {
        throw new Error('database is busy')
      })
      retryDelay.mockReturnValue(Promise.resolve())
    } else if (failure === 'crash before the hand-off') {
      const owner = { live: true }
      vi.spyOn(reopened, 'changed').mockImplementationOnce(() => {
        owner.live = false
        throw new Error('Interrupted after saving the reply')
      })
      await resumeBotGroupReplies(reopened, () => owner.live).catch(() => {})
      expect(reopened.store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'turn' }])
      expect(reopened.store.messages(group.id).filter((message) => message.mentioned)).toEqual([])
      db.close()
      reopened = open().groups
    }
    await resumeBotGroupReplies(reopened, () => true)
    await resumeBotGroupReplies(reopened, () => true)

    const handoffs = reopened.store.messages(group.id).filter((message) => message.mentioned)
    expect(handoffs.map((message) => message.turns[0]?.botId)).toEqual(['bot-1'])
    expect(reopened.store.pendingReplyIntents(0)).toEqual([])
    expect(reopened.store.messages(group.id).map((row) => [row.id, row.turns[0]?.reply])).toEqual([
      ['post-1', 'Started'],
      ['later-post', undefined],
      ['mail:report', '@Writer finish'],
      [handoffs[0]?.id, undefined]
    ])
  })

  it('wake the member that started the worker, down the whole follow-up chain', () => {
    const { groups, first } = room()
    const second = start(first)
    const third = start(second)
    for (const id of [first, second, third]) {
      expect(narrowGroupMailBatch(groups, SESSION, [report(id)]).messages).toEqual([report(id)])
    }
  })
})
