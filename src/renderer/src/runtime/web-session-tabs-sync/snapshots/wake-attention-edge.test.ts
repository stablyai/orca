import { describe, expect, it } from 'vitest'
import { isWakeAttentionEdge } from './wake-attention-edge'

const HIDDEN_AT = 1_000

describe('isWakeAttentionEdge', () => {
  it('announces a state, segment or turn-end change from the row the window holds', () => {
    const working = { state: 'working' as const, stateStartedAt: 500 }
    expect(isWakeAttentionEdge(working, { state: 'done', stateStartedAt: 1_500 }, HIDDEN_AT)).toBe(
      true
    )
    expect(
      isWakeAttentionEdge(working, { state: 'waiting', stateStartedAt: 1_500 }, HIDDEN_AT)
    ).toBe(true)
    const done = { state: 'done' as const, stateStartedAt: 500, turnEndedAt: 600 }
    expect(isWakeAttentionEdge(done, { ...done, turnEndedAt: 1_700 }, HIDDEN_AT)).toBe(true)
  })

  it('stays quiet for a re-stamp of the row the window holds', () => {
    const waiting = { state: 'waiting' as const, stateStartedAt: 500 }
    expect(isWakeAttentionEdge(waiting, { ...waiting }, HIDDEN_AT)).toBe(false)
  })

  it('treats a pane the window never held as seen unless it began after the hide', () => {
    expect(isWakeAttentionEdge(undefined, { state: 'done', stateStartedAt: 500 }, HIDDEN_AT)).toBe(
      false
    )
    expect(
      isWakeAttentionEdge(undefined, { state: 'blocked', stateStartedAt: 1_200 }, HIDDEN_AT)
    ).toBe(true)
  })
})
