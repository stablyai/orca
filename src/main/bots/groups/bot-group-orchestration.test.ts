import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { BotGroupOrchestrationConfig } from '#shared/bots/groups/bot-group'
import type { GroupJournal } from '#shared/bots/groups/bot-group-turn-takeovers'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import {
  advanceGroupOrchestration,
  cancelOrchestrationRunByMessageId,
  cancelRoomOrchestrations,
  settleOrchestratedTurnFailure
} from './bot-group-orchestration'
import { reserveOrchestratedInitialSend } from './bot-group-orchestration-plan'
import { runtimeBotGroups } from './bot-group-runtime'
import { groupTurnSnapshot as snapshot } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() =>
  vi.fn(async (): Promise<{ snapshot: GroupJournal }> => ({
    snapshot: { items: [], submissions: [] }
  }))
)
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent })
  })
}))

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

function makeBot(id: string, name: string, folder: string, agent: BotAgent = 'claude'): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder,
    folderWorkspaceId: `folder:${folder}`,
    agent,
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
}

const BOTS: Bot[] = [
  makeBot('bot-lead', 'Lead', 'lead'),
  makeBot('bot-arch', 'Architect', 'arch'),
  makeBot('bot-fe', 'Frontend', 'fe'),
  makeBot('bot-rev', 'Reviewer', 'rev', 'codex')
]

function createRoom(orchestration: BotGroupOrchestrationConfig) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-orchestration-'))
  const path = join(directory, 'orchestration.db')
  const db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: {
          assertEnabled: () => {},
          enabled: () => true,
          list: () => BOTS
        }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration tests only use these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  const groupId = 'room-orch'
  store.put({
    id: groupId,
    name: 'Squad',
    hostId: 'local',
    revision: 1,
    folder: '/work/squad',
    folderWorkspaceId: 'folder:squad',
    createdAt: 0,
    members: BOTS.map((bot) => ({ botId: bot.id, sessionId: `bot-group-member-${bot.id}` })),
    replyMode: { kind: 'mentions' },
    orchestration
  })
  return { groups, store, groupId }
}

it('executes coordinator plan -> parallel stage -> serial stage -> synthesis without stray @mention hand-offs', async () => {
  const { groups, store, groupId } = createRoom({
    mode: 'coordinator',
    coordinatorBotId: 'bot-lead',
    synthesize: true,
    onTaskFailure: 'continue'
  })
  await resumeBotGroupReplies(groups, () => true)
  const group = store.get(groupId)
  const reserved = await reserveOrchestratedInitialSend({
    groups,
    group,
    threadId: undefined,
    bots: BOTS,
    hasCommand: false,
    audience: BOTS.map((bot) => bot.id),
    messageId: 'post-1'
  })
  expect(reserved).not.toBeNull()
  expect(reserved!.turns).toHaveLength(1)
  expect(reserved!.turns[0].botId).toBe('bot-lead')

  const root = store.append(
    {
      id: 'post-1',
      groupId,
      author: { kind: 'owner' },
      text: '@everyone Design and review the orchestrator',
      createdAt: 1,
      turns: reserved!.turns,
      orchestration: reserved!.orchestration
    },
    reserved!.contexts
  )
  const planOp = root.turns[0].operationId
  const planReply = [
    'Splitting into two parallel tracks followed by review.',
    '```orca-plan',
    JSON.stringify({
      summary: 'Parallel architecture & UI, then review',
      synthesize: true,
      stages: [
        {
          title: 'Design & UI',
          tasks: [
            { bot: 'Architect', instruction: 'Design DAG state machine' },
            { bot: 'Frontend', instruction: 'Design progress card' }
          ]
        },
        {
          title: 'Audit',
          tasks: [{ bot: 'Reviewer', instruction: 'Check race conditions' }]
        }
      ]
    }),
    '```'
  ].join('\n')

  journal.mockResolvedValueOnce({ snapshot: snapshot(planOp, 'success', say(planReply)) })
  await noteBotGroupMemberReply(groups.runtime, 'bot-group-member-bot-lead', planOp)

  await vi.waitFor(() => {
    const afterPlan = store.message('post-1')?.orchestration
    expect(afterPlan?.status).toBe('running')
    expect(afterPlan?.activeStageIndex).toBe(0)
    expect(afterPlan?.stages).toHaveLength(3)
    expect(afterPlan?.stages[0].tasks.map((task) => task.status)).toEqual(['running', 'running'])
  })

  // Stage 0: Architect finishes first (and mentions @Reviewer, which must NOT trigger raw mention hand-off).
  const stage0 = store.message('post-1')!.orchestration!.stages[0]
  const archOp = stage0.tasks[0].operationId!
  const feOp = stage0.tasks[1].operationId!

  journal.mockResolvedValueOnce({
    snapshot: snapshot(archOp, 'success', say('Schema ready. Note for @Reviewer later.'))
  })
  await noteBotGroupMemberReply(groups.runtime, 'bot-group-member-bot-arch', archOp)

  // Stage 1 must NOT start while Frontend is still running.
  await vi.waitFor(() => {
    const mid = store.message('post-1')!.orchestration!
    expect(mid.stages[0].tasks[0].status).toBe('completed')
    expect(mid.stages[0].tasks[1].status).toBe('running')
    expect(mid.activeStageIndex).toBe(0)
    expect(mid.stages[1].status).toBe('pending')
  })
  expect(store.messages(groupId).filter((line) => line.mentioned)).toHaveLength(0)

  // Frontend finishes -> Stage 1 (Reviewer) automatically dispatches.
  journal.mockResolvedValueOnce({ snapshot: snapshot(feOp, 'success', say('Card UI designed.')) })
  await noteBotGroupMemberReply(groups.runtime, 'bot-group-member-bot-fe', feOp)

  await vi.waitFor(() => {
    const afterStage0 = store.message('post-1')!.orchestration!
    expect(afterStage0.stages[0].status).toBe('completed')
    expect(afterStage0.activeStageIndex).toBe(1)
    expect(afterStage0.stages[1].status).toBe('running')
    expect(afterStage0.stages[1].tasks[0].status).toBe('running')
  })

  // Reviewer finishes -> Stage 2 (Coordinator synthesis) automatically dispatches.
  const revOp = store.message('post-1')!.orchestration!.stages[1].tasks[0].operationId!
  journal.mockResolvedValueOnce({ snapshot: snapshot(revOp, 'success', say('No races found.')) })
  await noteBotGroupMemberReply(groups.runtime, 'bot-group-member-bot-rev', revOp)

  await vi.waitFor(() => {
    const afterStage1 = store.message('post-1')!.orchestration!
    expect(afterStage1.activeStageIndex).toBe(2)
    expect(afterStage1.stages[2].kind).toBe('synthesize')
    expect(afterStage1.stages[2].tasks[0].status).toBe('running')
  })

  // Coordinator synthesis finishes -> orchestration run completes.
  const synthOp = store.message('post-1')!.orchestration!.stages[2].tasks[0].operationId!
  journal.mockResolvedValueOnce({
    snapshot: snapshot(synthOp, 'success', say('Unified final answer.'))
  })
  await noteBotGroupMemberReply(groups.runtime, 'bot-group-member-bot-lead', synthOp)

  await vi.waitFor(() => {
    const finalRun = store.message('post-1')!.orchestration!
    expect(finalRun.status).toBe('completed')
    expect(finalRun.stages.every((stage) => stage.status === 'completed')).toBe(true)
  })
})

it('stops remaining stages on task failure when onTaskFailure is stop and handles room stop', async () => {
  const { groups, store, groupId } = createRoom({
    mode: 'sequential',
    synthesize: false,
    onTaskFailure: 'stop'
  })
  const group = store.get(groupId)
  const reserved = await reserveOrchestratedInitialSend({
    groups,
    group,
    threadId: undefined,
    bots: BOTS,
    hasCommand: false,
    audience: BOTS.map((bot) => bot.id),
    messageId: 'post-seq'
  })
  expect(reserved?.orchestration.mode).toBe('sequential')
  const root = store.append(
    {
      id: 'post-seq',
      groupId,
      author: { kind: 'owner' },
      text: '@everyone sequential check',
      createdAt: 1,
      turns: reserved!.turns,
      orchestration: reserved!.orchestration
    },
    reserved!.contexts
  )

  await settleOrchestratedTurnFailure(
    groups,
    root.id,
    root.turns[0],
    new Error('Simulated provider outage')
  )
  const failed = store.message('post-seq')!.orchestration!
  expect(failed.status).toBe('failed')
  expect(failed.stages[0].tasks[0].status).toBe('failed')
  expect(failed.stages[1].status).toBe('stopped')

  // Verify run-scoped cancel stops only the selected run and leaves concurrent runs active.
  const planning = store.append({
    id: 'post-plan-stop',
    groupId,
    author: { kind: 'owner' },
    text: '@everyone stop me',
    createdAt: 2,
    turns: [],
    orchestration: {
      mode: 'coordinator',
      status: 'planning',
      coordinatorBotId: 'bot-lead',
      coordinatorBotName: 'Lead',
      planOperationId: 'op-plan',
      synthesize: true,
      onTaskFailure: 'continue',
      activeStageIndex: -1,
      stages: []
    }
  })
  const sibling = store.append({
    id: 'post-plan-keep',
    groupId,
    author: { kind: 'owner' },
    text: '@everyone keep running',
    createdAt: 3,
    turns: [],
    orchestration: {
      mode: 'coordinator',
      status: 'planning',
      coordinatorBotId: 'bot-arch',
      coordinatorBotName: 'Architect',
      planOperationId: 'op-plan-keep',
      synthesize: true,
      onTaskFailure: 'continue',
      activeStageIndex: -1,
      stages: []
    }
  })
  const scoped = cancelOrchestrationRunByMessageId(groups, groupId, undefined, planning.id)
  expect(scoped.stoppedBotIds).toEqual(['bot-lead'])
  expect(scoped.stoppedOperationIds).toEqual(['op-plan'])
  expect(store.message(planning.id)?.orchestration?.status).toBe('stopped')
  expect(store.message(sibling.id)?.orchestration?.status).toBe('planning')

  cancelRoomOrchestrations(groups, groupId, undefined, undefined)
  expect(store.message(sibling.id)?.orchestration?.status).toBe('stopped')

  // Late completion after stop must remain a no-op.
  await advanceGroupOrchestration(
    groups,
    planning.id,
    { operationId: 'op-plan', botId: 'bot-lead', botName: 'Lead' },
    'success',
    { full: '```orca-plan\n{"stages":[]}\n```', text: '' },
    () => true
  )
  expect(store.message(planning.id)?.orchestration?.status).toBe('stopped')
})

it('preserves failed run status when onTaskFailure is continue and all remaining stage bots are unavailable', async () => {
  const { groups, store, groupId } = createRoom({
    mode: 'sequential',
    synthesize: false,
    onTaskFailure: 'continue'
  })
  const group = store.get(groupId)
  const reserved = await reserveOrchestratedInitialSend({
    groups,
    group,
    threadId: undefined,
    bots: BOTS.slice(0, 2),
    hasCommand: false,
    audience: ['bot-lead', 'bot-arch'],
    messageId: 'post-fail-skip'
  })
  const root = store.append(
    {
      id: 'post-fail-skip',
      groupId,
      author: { kind: 'owner' },
      text: '@Lead @Architect check',
      createdAt: 4,
      turns: reserved!.turns,
      orchestration: reserved!.orchestration
    },
    reserved!.contexts
  )
  // Mark bot-arch stopped for this post so stage 2 is skipped after stage 1 fails.
  const current = store.get(groupId)
  store.put({
    ...current,
    members: current.members.map((m) =>
      m.botId === 'bot-arch' ? { ...m, stoppedThroughSequence: root.sequence } : m
    )
  })
  await settleOrchestratedTurnFailure(groups, root.id, root.turns[0], new Error('Stage 1 boom'))
  const settled = store.message(root.id)!.orchestration!
  expect(settled.stages[0].status).toBe('failed')
  expect(settled.stages[1].status).toBe('stopped')
  expect(settled.stages[1].tasks[0].errorCode).toBe('botUnavailable')
  expect(settled.status).toBe('failed')
})
