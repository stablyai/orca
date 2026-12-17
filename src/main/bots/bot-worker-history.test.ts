import { expect, it } from 'vitest'
import type { BotChatHostTree } from '../../shared/bots/bot-chat-tree-model'
import { botChatTreeForViewer } from './bot-chat-tree-viewer'
import { workerLaunchSelections } from '../runtime/orchestration/workers/launch/worker-launch-observation'
import { BotChatTreeReadSchema } from '../../shared/bots/bot-chat-tree-schema'
import { workerHistory } from '../../renderer/src/components/bots/bot-worker-history'

it('does not count host-admitted or legacy observed settings as provider-reported', () => {
  const selections = workerLaunchSelections(
    JSON.stringify({ runtime: { source: 'admitted', model: 'admitted-model', effort: 'high' } })
  )
  const finished = [
    { ...selections, observedModel: 'legacy-unverified', observedEffort: 'low' },
    { ...selections, providerReportedModel: 'confirmed-model' },
    { ...selections, providerReportedEffort: 'medium' }
  ].map((fields, i) => ({
    key: String(i),
    dispatchId: String(i),
    title: 'Task',
    state: 'done',
    startedAt: 1,
    settledAt: 2,
    attempt: { taskId: String(i), outcome: 'completed', ...fields }
  }))
  const read = BotChatTreeReadSchema.parse({
    chats: [
      {
        chatId: 'chat',
        title: 'Chat',
        origin: 'home',
        live: 'idle',
        lastActiveAt: 2,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished,
        finishedTotal: finished.length,
        failedTotal: 0
      }
    ],
    workspaceChats: {}
  })
  const history = workerHistory(read.chats, { kind: 'everyone' }, 0)
  expect(history.completed).toBe(3)
  expect(history.split).toEqual([
    [undefined, 2],
    ['confirmed-model', 1]
  ])
  expect(history.tasks.map(({ last }) => last.attempt)).toEqual([
    { taskId: '0', outcome: 'completed', admittedModel: 'admitted-model', admittedEffort: 'high' },
    {
      taskId: '1',
      outcome: 'completed',
      admittedModel: 'admitted-model',
      admittedEffort: 'high',
      providerReportedModel: 'confirmed-model'
    },
    {
      taskId: '2',
      outcome: 'completed',
      admittedModel: 'admitted-model',
      admittedEffort: 'high',
      providerReportedEffort: 'medium'
    }
  ])
})

it('keeps host failure diagnostics out of both shared worker history views', () => {
  const owner = { bot: {}, person: 'owner' as const }
  const viewerAlice = { bot: {}, person: { accountId: 'alice' } }
  const summary = 'Synthetic owner diagnostic sentinel'
  const worker = {
    key: 'worker:dispatch',
    dispatchId: 'dispatch',
    title: 'Failed worker',
    state: 'failed' as const,
    startedAt: 1,
    settledAt: 2,
    neverStarted: true as const,
    attempt: { taskId: 'task', outcome: 'failed' as const, admittedModel: 'model' }
  }
  const history: BotChatHostTree = {
    workspaceChats: {},
    chats: [
      {
        chatId: 'side',
        title: 'Side',
        origin: 'side',
        live: 'idle',
        lastActiveAt: 2,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [{ ...worker, summary }],
        finishedTotal: 1,
        failedTotal: 1
      }
    ]
  }
  const read = (viewer: Parameters<typeof botChatTreeForViewer>[1], workerHistory = true) =>
    botChatTreeForViewer(history, viewer, { page: true, workerHistory })

  expect(read(owner).chats[0].finished).toEqual([{ ...worker, summary }])
  for (const teammate of [viewerAlice, { ...owner, teammateReads: true as const }]) {
    const result = read(teammate)
    expect(JSON.stringify(result)).not.toContain(summary)
    expect(result.chats[0]).toMatchObject({
      finished: [worker],
      finishedTotal: 1,
      failedTotal: 1
    })
  }
  expect(read(viewerAlice, false).chats[0].finished[0].summary).toBe(summary)
})
