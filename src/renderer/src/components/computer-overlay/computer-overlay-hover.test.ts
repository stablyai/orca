import { describe, expect, it } from 'vitest'
import { createOverlayHover } from './computer-overlay-hover'

describe('createOverlayHover', () => {
  it('keeps the window taking clicks for the control the pointer is on when another is removed', () => {
    const sent: boolean[] = []
    const hover = createOverlayHover((value) => sent.push(value))

    // Allow is clicked, the pointer moves down to the status pill, then the approval card is removed.
    hover.enter('approval')
    hover.leave('approval')
    hover.enter('status')
    hover.leave('approval')
    expect(sent.at(-1)).toBe(true)

    hover.leave('status')
    expect(sent.at(-1)).toBe(false)
  })

  it('gives clicks back to the app behind when a control is removed under the pointer', () => {
    const sent: boolean[] = []
    const hover = createOverlayHover((value) => sent.push(value))

    hover.enter('approval')
    hover.leave('approval')

    expect(sent).toEqual([true, false])
  })
})
