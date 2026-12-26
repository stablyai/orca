import { describe, expect, it, vi } from 'vitest'

import {
  configureLazyArabicShapingJoiner,
  ensureArabicShapingJoinerForText
} from './terminal-arabic-shaping-joiner'

describe('ensureArabicShapingJoinerForText', () => {
  it('registers the joiner when a chunk boundary splits a Thai SARA AM cluster', () => {
    const registerCharacterJoiner = vi.fn((_handler: (text: string) => [number, number][]) => 1)
    const terminal = { registerCharacterJoiner, deregisterCharacterJoiner: vi.fn() }
    configureLazyArabicShapingJoiner(terminal, () => true)

    ensureArabicShapingJoinerForText(terminal, 'echo น้')
    expect(registerCharacterJoiner).not.toHaveBeenCalled()
    ensureArabicShapingJoinerForText(terminal, 'ำ\r\n')

    expect(registerCharacterJoiner).toHaveBeenCalledTimes(1)
    const joinRanges = registerCharacterJoiner.mock.calls[0][0]
    expect(joinRanges('مرحبا ทำ')).toEqual([
      [0, 5],
      [6, 8]
    ])
  })
})
