import { describe, expect, it } from 'vitest'
import type { BotLookState } from '../look-around/bot-look-around-state'
import {
  BotMoveLookAroundSchema,
  botMoveLookAround,
  withBotMoveLookAround
} from './bot-move-look-around'

const suggestion = {
  id: 's1',
  title: 'Close stale issues',
  why: 'Ten are idle',
  ask: 'Close them',
  createdAt: 1,
  runSessionId: 'old-run',
  status: 'open' as const
}

describe('a moved bot’s look-around record', () => {
  it('carries suggestions, dismissals, seen and tidy-up progress, never the runs', () => {
    const old: BotLookState = {
      armedAt: 5,
      runs: [{ sessionId: 'old-run', startedAt: 1, endedAt: 2 }],
      suggestions: [suggestion],
      dismissals: [{ title: 'Rename repo', at: 3 }],
      seenAt: 4,
      tidyUp: { runs: [{ sessionId: 'old-tidy', startedAt: 1 }], through: 7, checkedAt: 8 }
    }
    const carried = BotMoveLookAroundSchema.parse(
      JSON.parse(JSON.stringify(botMoveLookAround(old)))
    )
    expect(carried).toEqual({
      suggestions: [suggestion],
      dismissals: [{ title: 'Rename repo', at: 3 }],
      seenAt: 4,
      tidyUp: { through: 7, checkedAt: 8 }
    })
    const fresh: BotLookState = { runs: [], suggestions: [], dismissals: [] }
    const laid = withBotMoveLookAround(fresh, carried)
    expect(laid.runs).toEqual([])
    expect(laid.armedAt).toBeUndefined()
    expect(laid.suggestions).toEqual([suggestion])
    expect(laid.dismissals).toEqual([{ title: 'Rename repo', at: 3 }])
    expect(laid.seenAt).toBe(4)
    expect(laid.tidyUp).toEqual({ through: 7, checkedAt: 8, runs: [] })
  })
})
