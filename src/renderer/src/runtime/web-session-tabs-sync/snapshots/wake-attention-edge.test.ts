import { expect, it } from 'vitest'
import { isWakeAttentionEdge } from './wake-attention-edge'

it('distinguishes a later turn end in the same done segment from a restamp', () => {
  const done = { state: 'done' as const, stateStartedAt: 500, turnEndedAt: 600 }
  expect(isWakeAttentionEdge(done, { ...done })).toBe(false)
  expect(isWakeAttentionEdge(done, { ...done, turnEndedAt: 1_700 })).toBe(true)
  expect(isWakeAttentionEdge(done, { state: 'done', stateStartedAt: 1_700 })).toBe(false)
})
