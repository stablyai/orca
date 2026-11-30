import { expect, it } from 'vitest'
import {
  agentMessageSessionWorker,
  agentMessageWorkerEvidence
} from '../../../shared/agent-session/view/messages/agent-message-dispatch'
import { botChatTreeWorkerIsWorking, chatRunningCount } from '../../../shared/bots/bot-chat-tree'
import { botChatTreeDispatchWorker } from '../../../shared/bots/bot-chat-tree-model'
import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking,
  type OrchestrationSessionWorker
} from '../../../shared/orchestration-session-workers'
import { sessionWorkerLook } from './orchestration-session-worker-status'

it('keeps an open dispatch idle between turns across the transcript and worker lists', () => {
  const dispatchId = 'dispatch-1'
  const dispatch = {
    id: dispatchId,
    chatId: 'home',
    settled: false,
    failed: false,
    at: 1,
    worktreeId: null
  }
  const worker: OrchestrationSessionWorker = {
    dispatchId,
    taskId: 'task-1',
    runId: 'run-1',
    title: 'Review release notes',
    agent: 'codex',
    state: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: 1,
    settledAt: null
  }

  for (const [activity, dot, expected] of [
    ['done', 'done', false],
    ['working', 'working', true]
  ] as const) {
    const record = { ...worker, activity }
    const local = agentMessageSessionWorker({ agentStartDispatchId: dispatchId }, [record])
    const foreign = agentMessageWorkerEvidence(undefined, dispatchId, { dot })
    const bot = botChatTreeDispatchWorker({ dispatch, chatId: 'home' }, record)

    expect(sessionWorkerIsRunning(record)).toBe(true)
    expect(local && sessionWorkerLook(local).status === 'working').toBe(expected)
    expect(foreign && sessionWorkerLook(foreign).status === 'working').toBe(expected)
    expect(sessionWorkerLook(record).group === 'working').toBe(expected)
    expect(botChatTreeWorkerIsWorking(bot)).toBe(expected)
    expect(chatRunningCount({ running: [bot], runningTotal: 1 })).toBe(expected ? 1 : 0)
    expect(sessionWorkerIsWorking(record)).toBe(expected)
  }
})
