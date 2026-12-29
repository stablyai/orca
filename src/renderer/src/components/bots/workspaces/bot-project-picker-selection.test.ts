import { describe, expect, it } from 'vitest'
import { addBotProjectSelection, toggleBotProjectSelection } from './bot-project-picker-selection'

const ids = (count: number, prefix = 'p'): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`)

describe('bot project picker selection', () => {
  it('drops selections hidden on the new host so a shared Project cannot make 21', () => {
    const onHostA = ids(20)
    const onHostB = new Set(['p1', 'x'])
    const toggled = toggleBotProjectSelection(onHostA, 'x', onHostB, true)
    expect(toggled).toEqual(['p1', 'x'])
    expect(toggled.length).toBeLessThanOrEqual(20)
  })

  it('caps additions at the Project limit and ignores repeats on the same host', () => {
    const available = new Set(ids(21))
    const atLimit = ids(20)
    expect(toggleBotProjectSelection(atLimit, 'p21', available, true)).toEqual(atLimit)
    expect(addBotProjectSelection(atLimit, 'p21', available, true)).toEqual(atLimit)
    expect(addBotProjectSelection(['p1'], 'p1', available, true)).toEqual(['p1'])
  })

  it('replaces and prunes selections when the host supports only one Project', () => {
    const available = new Set(['old', 'new'])
    expect(toggleBotProjectSelection(['old'], 'new', available, false)).toEqual(['new'])
    expect(addBotProjectSelection(['old', 'hidden'], 'new', available, false)).toEqual(['new'])
  })
})
