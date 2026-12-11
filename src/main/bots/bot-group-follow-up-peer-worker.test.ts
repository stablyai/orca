import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { readBotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups } from './bot-group-runtime'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'

const { journal } = vi.hoisted(() => ({ journal: vi.fn() }))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent: async () => true })
  })
}))

const SCOUT_SESSION = 'bot-group-member-scout'
const WRITER_SESSION = 'bot-group-member-writer'
const SCOUT_TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SCOUT_SESSION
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

function makeSnapshot(turnId: string, opId: string, completedAt: number, text: string) {
  return {
    items: [
      {
        itemId: turnId,
        revision: 1,
        sequence: 1,
        observedAt: completedAt,
        body: {
          kind: 'turn' as const,
          turnId,
          state: 'completed' as const,
          userItemId: `prompt-${turnId}`,
          startedAt: completedAt - 5,
          completedAt,
          outcome: 'success' as const
        }
      },
      {
        itemId: `prompt-${turnId}`,
        revision: 1,
        sequence: 2,
        observedAt: completedAt - 5,
        turnScope: { kind: 'turn' as const, turnItemId: turnId },
        body: {
          kind: 'message' as const,
          role: 'user' as const,
          blocks: [{ type: 'text' as const, text: 'Mail wake' }]
        }
      },
      {
        itemId: `reply-${turnId}`,
        revision: 1,
        sequence: 3,
        observedAt: completedAt,
        turnScope: { kind: 'turn' as const, turnItemId: turnId },
        body: {
          kind: 'message' as const,
          role: 'assistant' as const,
          blocks: [{ type: 'text' as const, text }]
        }
      }
    ],
    submissions: [
      { clientMessageId: opId, providerItemId: `prompt-${turnId}`, dispatchState: 'accepted' }
    ]
  }
}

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
    members: [
      { botId: 'bot-0', sessionId: SCOUT_SESSION },
      { botId: 'bot-1', sessionId: WRITER_SESSION }
    ],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  store.append({
    id: 'post-1',
    groupId: group.id,
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: [{ ...SCOUT_TURN, operationId: 'op-1' }]
  })
  runId = db.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const worker = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'w',
    taskRunId: runId,
    startOptions: {}
  }).dispatch.id
  store.bindWorker(worker, 'op-1')
  return { groups, worker }
}

function reserveMail(
  groups: ReturnType<typeof open>['groups'],
  sessionId: string,
  operationId: string,
  messageIds: readonly string[]
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
  reserveGroupMailTurn(groups, {
    sessionId,
    operationId,
    body: {
      from: {
        orchestration: {
          message: 'mail-notice',
          messages: messageIds.map((messageId) => ({ messageId }))
        }
      }
    }
  } as never)
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-room-follow-up-peer-'))
  journal.mockReset()
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('bot group peer reply and worker mail follow-ups', () => {
  it('posts same-host peer bot replies chronologically and recovers them on restart, while keeping responder asks anchored', async () => {
    const { groups } = room()
    const { store } = groups
    const root = store.message('post-1')!
    const ask = db.admitBotRequest({
      rootKey: root.id,
      fromBotId: 'bot-0',
      toBotId: 'bot-1',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({
        group: {
          id: 'room-1',
          rootRequestId: root.id,
          rootSequence: root.sequence,
          sourceSessionId: SCOUT_SESSION,
          targetSessionId: WRITER_SESSION
        }
      }),
      message: {
        runId,
        from: `orca_session_id:${SCOUT_SESSION}`,
        to: `orca_session_id:${WRITER_SESSION}`,
        subject: 'Check release notes',
        body: 'Can you verify?',
        type: 'question'
      }
    })
    expect(ask.kind).toBe('sent')
    if (ask.kind !== 'sent') {
      throw new Error('expected admitted peer ask')
    }

    // Responder receiving the peer ask must stay under the asker's request without mailFollowUp.
    reserveMail(groups, WRITER_SESSION, 'op-writer-ask', [ask.message.id])
    const responderLine = store.operationMessage('op-writer-ask')!
    expect(responderLine.mailFollowUp).toBeUndefined()
    expect(responderLine.requester).toMatchObject({ id: 'bot-0', name: 'Scout' })

    // Same-host peer bot replies back on the same thread; asker wake must set mailFollowUp.
    const peerReply = db.insertMessage({
      runId,
      from: `orca_session_id:${WRITER_SESSION}`,
      to: `orca_session_id:${SCOUT_SESSION}`,
      subject: 'Re: Check release notes',
      body: 'Looks good.',
      type: 'status',
      threadId: ask.message.id,
      replyTo: ask.message.id
    })
    reserveMail(groups, SCOUT_SESSION, 'op-scout-peer-reply', [peerReply.id])
    const peerReplyLine = store.operationMessage('op-scout-peer-reply')!
    expect(peerReplyLine.mailFollowUp).toBe(true)
    expect(peerReplyLine.answeredBy).toMatchObject({ id: 'bot-1', name: 'Writer' })

    store.append({
      id: 'post-newer',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Meanwhile another update',
      createdAt: 10,
      turns: []
    })

    journal.mockResolvedValueOnce({
      snapshot: makeSnapshot(
        'turn-peer',
        'op-scout-peer-reply',
        20,
        'Writer confirmed release notes look good.'
      )
    })
    await noteBotGroupMemberReply(groups.runtime, SCOUT_SESSION, 'turn-peer')

    const page = await readBotGroupTranscript((query) => readRoom(groups.runtime, query), null)
    const timeline = botGroupRoomTimeline(page.messages, page.replies)
    const postedIndex = timeline.findIndex(
      (row) => row.detached && row.turns[0]?.operationId === 'op-scout-peer-reply'
    )
    const newerIndex = timeline.findIndex((row) => row.id === 'post-newer')
    expect(newerIndex).toBeGreaterThan(-1)
    expect(postedIndex).toBeGreaterThan(newerIndex)
    expect(timeline[postedIndex]?.turns[0]?.reply).toBe('Writer confirmed release notes look good.')

    // An unsettled same-host peer reply wake recovers on host restart.
    const secondReply = db.insertMessage({
      runId,
      from: `orca_session_id:${WRITER_SESSION}`,
      to: `orca_session_id:${SCOUT_SESSION}`,
      subject: 'Re: Check release notes 2',
      body: 'Second check.',
      type: 'status',
      threadId: ask.message.id,
      replyTo: ask.message.id
    })
    reserveMail(groups, SCOUT_SESSION, 'op-scout-peer-reply-2', [secondReply.id])
    db.close()
    const { groups: reopened } = open()
    journal.mockResolvedValueOnce({
      snapshot: makeSnapshot(
        'turn-peer-2',
        'op-scout-peer-reply-2',
        30,
        'Recovered peer reply after restart.'
      )
    })
    await resumeBotGroupReplies(reopened, () => true)
    const afterRestart = await readBotGroupTranscript(
      (query) => readRoom(reopened.runtime, query),
      null
    )
    const restartTimeline = botGroupRoomTimeline(afterRestart.messages, afterRestart.replies)
    expect(
      restartTimeline.find(
        (row) => row.detached && row.turns[0]?.operationId === 'op-scout-peer-reply-2'
      )?.turns[0]?.reply
    ).toBe('Recovered peer reply after restart.')
  })

  it('marks owned worker question, status, and mixed batches as mailFollowUp, posts chronologically, and recovers on restart', async () => {
    const { groups, worker } = room()
    const { store } = groups
    const workerQuestion = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SCOUT_SESSION}`,
      subject: 'Need clarification',
      body: 'Which branch?',
      type: 'question'
    })
    const workerStatus = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SCOUT_SESSION}`,
      subject: 'Progress update',
      body: 'Halfway done',
      type: 'status'
    })
    const workerDone = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SCOUT_SESSION}`,
      subject: 'Completed',
      body: 'All green',
      type: 'worker_done'
    })

    reserveMail(groups, SCOUT_SESSION, 'op-worker-question', [workerQuestion.id])
    reserveMail(groups, SCOUT_SESSION, 'op-worker-status', [workerStatus.id])
    reserveMail(groups, SCOUT_SESSION, 'op-worker-mixed', [workerStatus.id, workerDone.id])

    expect(store.operationMessage('op-worker-question')?.mailFollowUp).toBe(true)
    expect(store.operationMessage('op-worker-status')?.mailFollowUp).toBe(true)
    expect(store.operationMessage('op-worker-mixed')?.mailFollowUp).toBe(true)

    store.append({
      id: 'post-between',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'New post while worker ran',
      createdAt: 10,
      turns: []
    })

    journal.mockResolvedValueOnce({
      snapshot: makeSnapshot('turn-q', 'op-worker-question', 20, 'Answered worker question.')
    })
    await noteBotGroupMemberReply(groups.runtime, SCOUT_SESSION, 'turn-q')

    // Quiet wake (NO_REPLY) on a status mailFollowUp must post no detached row.
    journal.mockResolvedValueOnce({
      snapshot: makeSnapshot('turn-s', 'op-worker-status', 25, 'NO_REPLY')
    })
    await noteBotGroupMemberReply(groups.runtime, SCOUT_SESSION, 'turn-s')

    // Mixed [status, worker_done] batch recovers on restart.
    db.close()
    const { groups: reopened } = open()
    journal.mockResolvedValueOnce({
      snapshot: makeSnapshot('turn-m', 'op-worker-mixed', 30, 'Worker mixed batch summary.')
    })
    await resumeBotGroupReplies(reopened, () => true)

    const page = await readBotGroupTranscript((query) => readRoom(reopened.runtime, query), null)
    const timeline = botGroupRoomTimeline(page.messages, page.replies)
    const betweenIndex = timeline.findIndex((row) => row.id === 'post-between')
    const detachedOps = timeline
      .filter((row) => row.detached)
      .map((row) => ({
        op: row.turns[0]?.operationId,
        reply: row.turns[0]?.reply,
        index: timeline.indexOf(row)
      }))
    expect(detachedOps).toEqual([
      {
        op: 'op-worker-question',
        reply: 'Answered worker question.',
        index: expect.any(Number)
      },
      {
        op: 'op-worker-mixed',
        reply: 'Worker mixed batch summary.',
        index: expect.any(Number)
      }
    ])
    expect(detachedOps[0]!.index).toBeGreaterThan(betweenIndex)
    expect(detachedOps[1]!.index).toBeGreaterThan(detachedOps[0]!.index)
  })
})
