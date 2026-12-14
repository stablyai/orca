import { describe, expect, it } from 'vitest'
import { usageColumnSlots } from './account-usage-slots'

const weekly = { usedPercent: 40, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
const session = { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null }
const fable = { usedPercent: 10, windowMinutes: 10_080, resetsAt: null, resetDescription: null }

describe('usageColumnSlots', () => {
  it('keeps a weekly-only reading under Weekly and a 5h-only reading under 5h', () => {
    const w = { window: weekly }
    const s = { window: session }
    expect(usageColumnSlots({ weekly, session: null }, [w], false)).toEqual({
      slots: [w, null],
      labeled: false
    })
    expect(usageColumnSlots({ weekly: null, session }, [s], false)).toEqual({
      slots: [null, s],
      labeled: false
    })
  })

  it('labels a lone window that belongs to neither shared column', () => {
    const f = { window: fable }
    expect(usageColumnSlots({ weekly: null, session: null }, [f], false)).toEqual({
      slots: [f],
      labeled: true
    })
  })
})
