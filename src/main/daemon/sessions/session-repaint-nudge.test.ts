import { describe, expect, it, vi } from 'vitest'
import { repaintAfterScrollbackClear } from './session-repaint-nudge'

describe('repaintAfterScrollbackClear', () => {
  it('leaves Windows PowerShell to its Ctrl+L nudge at an empty prompt', () => {
    const repaint = { requestRepaint: vi.fn() }
    repaintAfterScrollbackClear(repaint, true)
    expect(repaint.requestRepaint).not.toHaveBeenCalled()
  })

  it('repaints Windows PowerShell away from an empty prompt, where the Ctrl+L nudge is skipped', () => {
    const repaint = { requestRepaint: vi.fn() }
    repaintAfterScrollbackClear(repaint, false)
    expect(repaint.requestRepaint).toHaveBeenCalledOnce()
  })

  it('does nothing for a lone output plane with no program bound', () => {
    expect(() => repaintAfterScrollbackClear(undefined, false)).not.toThrow()
  })
})
