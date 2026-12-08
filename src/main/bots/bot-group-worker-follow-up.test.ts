import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { readBotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups } from './bot-group-runtime'

const { journal } = vi.hoisted(() => ({ journal: vi.fn() }))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent: async () => true })
  })
}))

const SESSION = 'bot-group-member-scout'
const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-worker-follow-up-'))
})
afterEach(() => {
  journal.mockReset()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

function readRoom(runtime: OrcaRuntimeService, options: Record<string, unknown> = {}) {
  const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
  return rpc.handler(rpc.params.parse({ groupId: 'room-1', ...options }), {
    runtime,
    caller: { kind: 'paired-device', deviceId: 'phone' },
    clientKind: 'mobile'
  })
}

function completedSnapshot(operationId: string, turnId: string, replyText: string, at: number) {
  return {
    items: [
      {
        itemId: turnId,
        revision: 1,
        sequence: 1,
        observedAt: at,
        body: {
          kind: 'turn' as const,
          turnId,
          state: 'completed' as const,
          userItemId: `${turnId}-prompt`,
          startedAt: at - 5,
          completedAt: at,
          outcome: 'success' as const
        }
      },
      {
        itemId: `${turnId}-prompt`,
        revision: 1,
        sequence: 2,
        observedAt: at - 5,
        turnScope: { kind: 'turn' as const, turnItemId: turnId },
        body: {
          kind: 'message' as const,
          role: 'user' as const,
          blocks: [{ type: 'text' as const, text: 'Mail' }]
        }
      },
      {
        itemId: `${turnId}-reply`,
        revision: 1,
        sequence: 3,
        observedAt: at,
        turnScope: { kind: 'turn' as const, turnItemId: turnId },
        body: {
          kind: 'message' as const,
          role: 'assistant' as const,
          blocks: [{ type: 'text' as const, text: replyText }]
        }
      }
    ],
    submissions: [
      {
        clientMessageId: operationId,
        providerItemId: `${turnId}-prompt`,
        dispatchState: 'accepted'
      }
    ]
  }
}

describe('worker mail follow-ups in bot groups', () => {
  it('posts non-worker_done and mixed worker mail batches after newer posts while keeping NO_REPLY quiet', async () => {
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    const bots = {
      assertEnabled: () => {},
      list: () => [{ id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' }]
    }
    const runtime = { getOrchestrationDb: () => db, bots, notifyBotGroupsChanged: () => {} }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads and reservation only use the runtime ports above.
    const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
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
    groups.store.put(group)
    groups.store.append({
      id: 'post-1',
      groupId: group.id,
      author: { kind: 'owner' },
      text: 'Ship it',
      createdAt: 0,
      turns: [{ ...TURN, operationId: 'op-1' }]
    })
    const runId = db.createRun({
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
    groups.store.bindWorker(worker, 'op-1')
    const later = groups.store.append({
      id: 'later-post',
      groupId: group.id,
      author: { kind: 'owner' },
      text: 'Unrelated newer post',
      createdAt: 10,
      turns: []
    })

    const escalation = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'Blocked: need decision',
      type: 'escalation'
    })
    const status = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'Progress update',
      type: 'status'
    })
    const done = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'Finished',
      type: 'worker_done'
    })
    const question = db.insertMessage({
      runId,
      from: `dispatch:${worker}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'Need clarification',
      type: 'question'
    })

    const reserve = (operationId: string, messageIds: string[]) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
      reserveGroupMailTurn(groups, {
        sessionId: SESSION,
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

    reserve('op-escalation', [escalation.id])
    reserve('op-mixed', [status.id, done.id])
    reserve('op-quiet-question', [question.id])

    expect(groups.store.operationMessage('op-escalation')).toMatchObject({
      rootRequestId: 'post-1',
      mailFollowUp: true
    })
    expect(groups.store.operationMessage('op-mixed')).toMatchObject({
      rootRequestId: 'post-1',
      mailFollowUp: true
    })
    expect(groups.store.operationMessage('op-quiet-question')).toMatchObject({
      rootRequestId: 'post-1',
      mailFollowUp: true
    })

    journal.mockResolvedValueOnce({
      snapshot: completedSnapshot('op-escalation', 'turn-esc', 'Worker is blocked on A vs B.', 20)
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'turn-esc')

    journal.mockResolvedValueOnce({
      snapshot: completedSnapshot('op-mixed', 'turn-mixed', 'Worker finished with report.', 22)
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'turn-mixed')

    journal.mockResolvedValueOnce({
      snapshot: completedSnapshot('op-quiet-question', 'turn-q', '**NO_REPLY**', 25)
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'turn-q')

    const page = await readBotGroupTranscript((query) => readRoom(groups.runtime, query), null)
    const timeline = botGroupRoomTimeline(page.messages, page.replies)
    const laterIndex = timeline.findIndex((row) => row.id === later.id)
    const detached = timeline.filter((row) => row.detached)
    expect(detached.map((row) => row.turns[0]?.operationId)).toEqual(['op-escalation', 'op-mixed'])
    expect(detached.map((row) => row.turns[0]?.reply)).toEqual([
      'Worker is blocked on A vs B.',
      'Worker finished with report.'
    ])
    expect(timeline.findIndex((row) => row.detached)).toBeGreaterThan(laterIndex)
  })
})
