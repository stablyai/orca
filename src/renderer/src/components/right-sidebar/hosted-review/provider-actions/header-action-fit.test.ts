import { describe, expect, it } from 'vitest'
import { pickHeaderActionFit } from './header-action-fit'

// Widths measured in the app for "Resolve conflicts with AI": full, short, text only, icon only.
const WIDTHS = [177.7, 135, 119, 28]
const GAP = 8

describe('pickHeaderActionFit', () => {
  it('steps full, short, text only with Refresh, then short and text only in the menu, before icon only', () => {
    const steps: string[] = []
    for (let room = 260; room >= 20; room -= 1) {
      const pick = pickHeaderActionFit(WIDTHS, room, GAP)
      const step = `${pick.fit}${pick.refreshInMenu ? 'm' : 'r'}`
      if (steps.at(-1) !== step) {
        steps.push(step)
      }
    }
    expect(steps).toEqual(['0r', '1r', '2r', '1m', '2m', '3m'])
  })

  it('goes icon only when text only is 1px too wide, as at 280 with a classic scrollbar', () => {
    expect(pickHeaderActionFit(WIDTHS, 118, GAP)).toEqual({ fit: 3, refreshInMenu: true })
    expect(pickHeaderActionFit(WIDTHS, 119, GAP)).toEqual({ fit: 2, refreshInMenu: true })
  })
})
