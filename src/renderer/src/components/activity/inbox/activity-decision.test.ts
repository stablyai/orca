import { expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { readActivityDecision } from './activity-decision'

const request: AgentStatusEntry = {
  paneKey: 'tab:leaf',
  terminalTitle: 'Codex',
  state: 'waiting',
  prompt: '',
  stateHistory: [],
  updatedAt: 100,
  stateStartedAt: 90,
  orcaSessionId: 'first',
  toolName: 'request_user_input_async',
  interactivePrompt: '{"questions":[{"title":"【决策】发布吗？","options":["是","否"]}]}'
}
it('routes only live critical user questions, never permission waits or coordinator mail', () => {
  expect(readActivityDecision(request, 101)?.questions[0].options).toEqual([
    { label: '是' },
    { label: '否' }
  ])
  expect(readActivityDecision(request, 101)?.evidence).toMatchObject({
    toolName: 'request_user_input_async',
    sessionId: 'first',
    prompt: request.interactivePrompt
  })
  for (const change of [
    { state: 'blocked' },
    { toolName: 'Bash' },
    { interactivePrompt: '{"questions":[{"title":"Publish?"}]}' },
    { interactivePrompt: '{' },
    { restoredUnconfirmed: true },
    { orchestration: { taskId: 't', dispatchId: 'd' } }
  ] satisfies Partial<AgentStatusEntry>[]) {
    expect(readActivityDecision({ ...request, ...change }, 101)).toBeNull()
  }
  expect(readActivityDecision(request, 3600000)).toBeNull()
})
it('retains a fold across replays but isolates changes of prompt, wait or session', () => {
  const key = readActivityDecision(request, 101)?.version
  expect(key).toBeDefined()
  expect(readActivityDecision({ ...request, updatedAt: 101 }, 101)?.version).toBe(key)
  for (const change of [
    { orcaSessionId: 'second' },
    { stateStartedAt: 99 },
    { interactivePrompt: '{"questions":[{"title":"[decision] Release?"}]}' }
  ]) {
    const next = readActivityDecision({ ...request, ...change }, 101)
    expect(next).not.toBeNull()
    expect(next?.version).not.toBe(key)
  }
})

it('routes blocking questions without a marker but excludes routine choices and worker mail', () => {
  const waiting = (title: string) => ({
    ...request,
    interactivePrompt: JSON.stringify({ questions: [{ title }] })
  })
  expect(readActivityDecision(waiting('是否允许覆盖现有生产环境配置？'), 101)).not.toBeNull()
  expect(readActivityDecision(waiting('是否需要一份摘要？'), 101)).toBeNull()
  expect(
    readActivityDecision(
      { ...waiting('需要你决定才可以继续'), orchestration: { taskId: 'a', dispatchId: 'b' } },
      101
    )
  ).toBeNull()
})
