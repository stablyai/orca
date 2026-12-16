import { expect, it } from 'vitest'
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
