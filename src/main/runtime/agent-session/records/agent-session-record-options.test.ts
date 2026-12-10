import { expect, it } from 'vitest'
import { activeChatModelFallback } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  markAgentSessionModelFallback,
  pickAgentSessionOption
} from './agent-session-record-options'

it('keeps the picked model through a usage-limit fallback, and lets a pick made meanwhile stand', () => {
  const picked = agentSessionRecordFixture({
    sessionId: 'chat',
    options: { model: 'fable', effort: 'high' }
  })
  const fallback = { from: 'fable', to: 'opus', turnItemId: 'turn-1', at: 5 }
  const begin = { kind: 'model-fallback' as const, fallback, now: 5 }
  const fallen = markAgentSessionModelFallback(picked, {
    ...begin,
    unchangedSince: picked.updatedAt
  })
  expect(fallen?.options).toEqual({ model: 'fable', effort: 'high' })
  expect(fallen && activeChatModelFallback(fallen)).toEqual(fallback)

  const pick = (key: string, value: string, record = fallen!, now = 9) =>
    pickAgentSessionOption(record, {
      sessionId: 'chat',
      fence: 1,
      key,
      value,
      models: undefined,
      now
    })
  expect(pick('effort', 'low').modelFallback).toEqual(fallback)
  expect(pick('model', 'sonnet').modelFallback).toBeUndefined()
  // The same model picked again is still the person's pick: a fallback from before it is refused.
  const repicked = pick('model', 'fable')
  expect(repicked.modelFallback).toBeUndefined()
  expect(
    markAgentSessionModelFallback(repicked, { ...begin, unchangedSince: fallen!.updatedAt })
  ).toBeNull()
  // Also when that pick lands in the same millisecond as the write before it.
  const sameTick = pick('model', 'fable', picked, picked.updatedAt)
  expect(
    markAgentSessionModelFallback(sameTick, { ...begin, unchangedSince: picked.updatedAt })
  ).toBeNull()

  const end = { kind: 'model-fallback-end' as const, now: 12 }
  const returned = markAgentSessionModelFallback(fallen!, { ...end, fallback })
  expect(returned?.modelFallback).toBeUndefined()
  expect(returned?.options).toEqual({ model: 'fable', effort: 'high' })
  // Only the fallback named ends: a later one, or none, is left alone.
  expect(
    markAgentSessionModelFallback(fallen!, { ...end, fallback: { ...fallback, at: 6 } })
  ).toBeNull()
  expect(markAgentSessionModelFallback(picked, { ...end, fallback })).toBeNull()
})
