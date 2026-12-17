import { describe, expect, it } from 'vitest'
import { pickHeaderActionFit } from './header-action-fit'

// Widths measured in the app for "Resolve conflicts with AI": full, short, text only; Refresh is 28.
const WIDTHS = [177.7, 135, 119]
const REFRESH = 28
const GAP = 8
const LINE = 248

describe('pickHeaderActionFit', () => {
  it('steps full, short, text only with Refresh, then short and text only in the menu, then its own line, never icon only', () => {
    const steps: string[] = []
    for (let room = 260; room >= 20; room -= 1) {
      const pick = pickHeaderActionFit(WIDTHS, REFRESH, room, GAP, LINE)
      const step = `${pick.fit}${pick.refreshInMenu ? 'm' : 'r'}${pick.wrapped ? 'w' : ''}`
      if (steps.at(-1) !== step) {
        steps.push(step)
      }
    }
    expect(steps).toEqual(['0r', '1r', '2r', '1m', '2m', '0rw', '0mw'])
  })

  it('moves to its own line when text only is 1px too wide, as at 280 with a classic scrollbar', () => {
    expect(pickHeaderActionFit(WIDTHS, REFRESH, 118, GAP, LINE)).toEqual({
      fit: 0,
      refreshInMenu: false,
      wrapped: true
    })
    expect(pickHeaderActionFit(WIDTHS, REFRESH, 119, GAP, LINE)).toEqual({
      fit: 2,
      refreshInMenu: true,
      wrapped: false
    })
  })

  it('keeps a label on its own line even when the line is narrower than every form', () => {
    expect(pickHeaderActionFit(WIDTHS, REFRESH, 20, GAP, 100).fit).toBe(2)
  })
})
