import { expect, it } from 'vitest'
import { chatModelState } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  markAgentSessionModelFallback,
  pickAgentSessionOption
} from './agent-session-record-options'

it('keeps the picked model through a usage-limit fallback until the person picks again', () => {
  const picked = agentSessionRecordFixture({
    sessionId: 'chat',
    options: { model: 'fable', effort: 'high' }
  })
  const fallback = { from: 'fable', to: 'opus', turnItemId: 'turn-1', at: 5 }
  const fallen = markAgentSessionModelFallback(picked, fallback, 5)
  expect(fallen.options).toEqual({ model: 'fable', effort: 'high' })
  expect(chatModelState(fallen)).toEqual({ preferred: 'fable', effective: 'opus', fallback })

  const pick = (key: string, value: string) =>
    pickAgentSessionOption(fallen, {
      sessionId: 'chat',
      fence: 1,
      key,
      value,
      models: undefined,
      now: 9
    })
  expect(pick('effort', 'low').modelFallback).toEqual(fallback)
  const repicked = pick('model', 'sonnet')
  expect(repicked.modelFallback).toBeUndefined()
  expect(chatModelState(repicked)).toEqual({
    preferred: 'sonnet',
    effective: 'sonnet',
    fallback: null
  })

  const returned = markAgentSessionModelFallback(fallen, null, 12)
  expect(returned.modelFallback).toBeUndefined()
  expect(returned.options).toEqual({ model: 'fable', effort: 'high' })
  expect(markAgentSessionModelFallback(picked, null, 12)).toBe(picked)
})
