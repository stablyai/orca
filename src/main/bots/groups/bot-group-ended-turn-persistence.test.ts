import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { completedGroupReplies } from './bot-group-completed-replies'
import { runtimeBotGroups } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { makeBot } from '../chats/bot-finished-chat-close.test-fixture'
import { journalSubmission } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal })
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

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

function turnSnapshot(
  id: string,
  options: {
    state?: 'completed' | 'interrupted'
    outcome?: AgentJournalTurnOutcome
    durationMs?: number
    startedAt?: number
    completedAt?: number
  },
  ...steps: AgentJournalItemBody[]
) {
  const userItemId = `${id}-prompt`
  const bodies: AgentJournalItemBody[] = [
    {
      kind: 'turn',
      state: options.state ?? 'completed',
      turnId: id,
      userItemId,
      ...(options.outcome ? { outcome: options.outcome } : {}),
      ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
      ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
      ...(options.completedAt !== undefined ? { completedAt: options.completedAt } : {})
    },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the repo' }] },
    ...steps
  ]
  const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
    itemId: sequence === 0 ? id : sequence === 1 ? userItemId : `${id}-${sequence}`,
    revision: 1,
    sequence,
    observedAt: options.completedAt ?? 20,
    turnScope: { kind: 'turn', turnItemId: id },
    body
  }))
  return {
    items,
    submissions: [journalSubmission({ clientMessageId: id, providerItemId: userItemId })]
  }
}

let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-group-ended-turn-'))
  journal.mockReset()
})

afterEach(() => {
  db?.close()
  rmSync(directory, { recursive: true, force: true })
})

function openRuntime() {
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const changed = vi.fn()
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: changed,
        records: {
          departures: NO_MOVING_BOTS,
          assertEnabled: () => {},
          list: () => [{ id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' }]
        }
      },
      orchestration: { getOrchestrationDb: () => db }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise real group persistence and RPC with stubbed host ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { groups, changed }
}

function seedGroup(groups: ReturnType<typeof openRuntime>['groups'], id = 'room-1') {
  groups.store.put({
    id,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: SESSION }],
    threads: [{ id: 'thread-1', createdAt: 0, members: [{ botId: 'bot-0', sessionId: SESSION }] }],
    replyMode: { kind: 'all' }
  })
}

describe('ended group turn persistence and bounded room reads', () => {
  it('recovers each follow-up boundary when the turn ended before its reply was saved', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    const posts = ['first', 'second', 'third'].map((operationId) =>
      groups.store.append({
        id: operationId,
        groupId,
        author: { kind: 'owner' },
        text: operationId,
        createdAt: 10,
        turns: [{ ...TURN, operationId }]
      })
    )
    const prompt = (text: string): AgentJournalItemBody => ({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    })
    const snapshot = turnSnapshot('first', {}, prompt('second'), prompt('third'), say('Done'))
    for (const [id, row] of [
      ['second', 2],
      ['third', 3]
    ] as const) {
      snapshot.submissions.push(
        journalSubmission({
          clientMessageId: `${id}-attempt`,
          queuedMessageId: id,
          providerItemId: snapshot.items[row].itemId,
          answeredInTurn: { via: 'steer', turnItemId: 'first' }
        })
      )
    }
    journal.mockResolvedValueOnce({ snapshot })
    await completedGroupReplies(groups, posts, { groupId })
    expect(groups.store.message('first')?.turns[0]).toMatchObject({
      reply: null,
      continuedBy: 'second'
    })
    expect(groups.store.message('second')?.turns[0]).toMatchObject({
      reply: null,
      continuedBy: 'third'
    })
    expect(groups.store.message('third')?.turns[0].reply).toBe('Done')
  })

  it('keeps a mail wake steered into a running turn from saving that turn as its own', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    const posts = [
      groups.store.append({
        id: 'open',
        groupId,
        author: { kind: 'owner' },
        text: 'Plan the release',
        createdAt: 10,
        turns: [{ ...TURN, operationId: 'open' }]
      }),
      groups.store.append({
        id: 'mail',
        groupId,
        author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
        text: "Scout read Peer's reply",
        createdAt: 11,
        turns: [{ ...TURN, operationId: 'mail', mailbox: true }]
      })
    ]
    const snapshot = turnSnapshot(
      'open',
      { outcome: 'success', durationMs: 1_080_821 },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Peer replied' }] },
      say('Summary')
    )
    snapshot.submissions.push(
      journalSubmission({
        clientMessageId: 'mail',
        providerItemId: snapshot.items[2].itemId,
        answeredInTurn: { via: 'steer', turnItemId: 'open' }
      })
    )
    journal.mockResolvedValueOnce({ snapshot })
    await completedGroupReplies(groups, posts, { groupId })
    expect(groups.store.message('open')?.turns[0]).toMatchObject({
      reply: 'Summary',
      durationMs: 1_080_821
    })
    const mail = groups.store.message('mail')?.turns[0]
    expect(mail?.durationMs).toBeUndefined()
    expect(mail?.outcome).toBeUndefined()
    expect(mail).toMatchObject({ reply: null, openerKeepsTurn: true })
  })

  it('quotes posts whose start failed, but not one whose turn failed after it reached the agent', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    for (const [id, text, reply] of [
      ['answered', '@Scout plan it', 'Planned'],
      ['first', '@Scout ship on Friday', undefined],
      ['second', '@Scout tell the testers', undefined]
    ] as const) {
      groups.store.append({
        id,
        groupId,
        author: { kind: 'owner' },
        text,
        createdAt: 1,
        turns: [{ ...TURN, operationId: id, ...(reply ? { reply } : {}) }]
      })
    }
    const refused = (
      queuedMessageId: string,
      kind: 'conversationOpenElsewhere' | 'providerExited',
      handover: Partial<AgentJournalSubmission>
    ) =>
      journalSubmission({
        clientMessageId: `${queuedMessageId}-attempt`,
        queuedMessageId,
        dispatchState: 'rejected',
        rejection: agentSessionFailureFact(kind),
        answeredInTurn: null,
        handoverRecorded: true,
        ...handover
      })
    const quotedNext = async (...submissions: AgentJournalSubmission[]) => {
      journal.mockResolvedValueOnce({ snapshot: { items: [], submissions } })
      const { contexts } = await reserveGroupTurns(
        groups,
        groups.store.get(groupId)!,
        undefined,
        [{ ...makeBot(), id: TURN.botId, name: TURN.botName }],
        [TURN.botId],
        { operationIdOf: () => 'next' }
      )
      return JSON.parse(contexts.get('next')!).map(({ text }: { text: string }) => text)
    }
    const notStarted = refused('second', 'conversationOpenElsewhere', {})
    expect(await quotedNext(refused('first', 'conversationOpenElsewhere', {}), notStarted)).toEqual(
      ['@Scout ship on Friday', '@Scout tell the testers']
    )
    expect(
      await quotedNext(refused('first', 'providerExited', { handedOverAt: 2 }), notStarted)
    ).toEqual(['@Scout tell the testers'])
  })
})
