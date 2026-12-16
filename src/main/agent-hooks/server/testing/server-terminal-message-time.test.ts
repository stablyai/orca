import { expect, it } from 'vitest'
import type { AgentHookEventPayload } from '../../../../shared/agent-hook-listener/listener-event'
import { reduceHostTurnEnd } from '../../../../shared/agent-hook-listener/state/agent-hook-turn-end-timing'
import { terminalMessageTiming } from '../server-message-time'
import type { EnrichedAgentHookEventPayload } from '../server-types'

const prompt: AgentHookEventPayload = {
  source: 'claude',
  paneKey: 'chat',
  connectionId: null,
  hookEventName: 'UserPromptSubmit',
  payload: { agentType: 'claude', state: 'working', prompt: 'Question' }
}

function receive(
  event: AgentHookEventPayload,
  at: number,
  previous?: EnrichedAgentHookEventPayload
): EnrichedAgentHookEventPayload {
  const turn = reduceHostTurnEnd(previous, event, at, true)
  return {
    ...event,
    ...turn,
    ...terminalMessageTiming(previous, event, 100, turn.turnEndedAt, at),
    receivedAt: at,
    stateStartedAt: at
  }
}

const reply: AgentHookEventPayload = {
  ...prompt,
  hookEventName: 'Stop',
  replyCandidate: 'Answer',
  payload: { ...prompt.payload, state: 'done', lastAssistantMessage: 'Answer' }
}

it('retains the reply clock when a Stop continuation carries only the cached preview', () => {
  const answered = receive(reply, 200, receive(prompt, 100))
  expect(answered.latestMessageAt).toBe(200)
  const continued = receive(
    { ...reply, stopHookActive: true, replyCandidate: undefined },
    400,
    answered
  )
  expect(continued.turnEndedAt).toBe(400)
  expect(continued.latestMessageAt).toBe(200)
})

it('dates a lead reply while the aggregate row is working and ignores a child reply', () => {
  const working = { ...reply, payload: { ...reply.payload, state: 'working' as const } }
  const answered = receive(working, 200, receive(prompt, 100))
  expect(answered.turnEndedAt).toBeUndefined()
  expect(answered.latestMessageAt).toBe(200)
  expect(receive({ ...working, toolAgentId: 'child' }, 400, answered).latestMessageAt).toBe(200)
})
