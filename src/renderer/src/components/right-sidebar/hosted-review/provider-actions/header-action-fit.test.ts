import { describe, expect, it } from 'vitest'
import { pickHeaderActionFit } from './header-action-fit'

// Widths measured in the app per form (full, text only); Refresh is 28.
const RESOLVE = [135, 119]
// Merge's split chevron counts toward both forms.
const MERGE = [103, 85]
const REFRESH = 28
const GAP = 8
const LINE = 248

const step = (widths: number[], room: number) => {
  const pick = pickHeaderActionFit(widths, REFRESH, room, GAP, LINE)
  return `${pick.fit}${pick.refreshInMenu ? 'm' : 'r'}${pick.wrapped ? 'w' : ''}`
}

describe('pickHeaderActionFit', () => {
  it('steps full, text only with Refresh, then full and text only in the menu, then its own line, never icon only', () => {
    const steps: string[] = []
    for (let room = 260; room >= 20; room -= 1) {
      const next = step(RESOLVE, room)
      if (steps.at(-1) !== next) {
        steps.push(next)
      }
    }
    expect(steps).toEqual(['0r', '1r', '0m', '1m', '0rw', '0mw'])
  })

  it('fits each action against its own width: Merge stays on the row where Resolve conflicts wraps', () => {
    // 118 is the room at 280 with a classic scrollbar.
    expect(step(RESOLVE, 118)).toBe('0rw')
    expect(step(MERGE, 118)).toBe('0m')
    expect(step(MERGE, 139)).toBe('0r')
  })

  it('drops the icon on its own line only when the full label is wider than the line', () => {
    expect(pickHeaderActionFit(RESOLVE, REFRESH, 20, GAP, 130).fit).toBe(1)
  })
})
