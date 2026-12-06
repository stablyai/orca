import { describe, expect, it } from 'vitest'
import { LOOK_AROUND_DEFAULTS } from '../../shared/bots/bot-look-around'
import { EMPTY_BOT_LOOK } from './bot-look-around-state'
import { lookAroundDueAt, lookAroundNextAt } from './bot-look-around-schedule'

const at = (hour: number, minute = 0): number => new Date(2026, 11, 2, hour, minute).getTime()

describe('lookAroundNextAt', () => {
  it('names the slot that runs, not one a recent look skips', () => {
    const setting = { ...LOOK_AROUND_DEFAULTS, every: 'every-2h' as const }
    const state = {
      ...EMPTY_BOT_LOOK,
      armedAt: new Date(2026, 10, 1).getTime(),
      runs: [{ sessionId: 's1', startedAt: at(9, 30), endedAt: at(9, 34) }]
    }
    expect(lookAroundDueAt(setting, state, at(10))).toBeNull()
    expect(lookAroundNextAt(setting, state, at(9, 40))).toBe(at(12))
  })
})
