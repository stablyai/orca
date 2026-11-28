import { describe, expect, it, vi } from 'vitest'
import { repaintAfterScrollbackClear } from './session-repaint-nudge'

describe('repaintAfterScrollbackClear', () => {
  it('asks a macOS or Linux program to redraw, since PowerShell’s Ctrl+L nudge does not run there', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const repaint = { requestRepaint: vi.fn() }
      repaintAfterScrollbackClear(repaint, platform, false)
      expect(repaint.requestRepaint).toHaveBeenCalledOnce()
    }
  })

  it('leaves Windows PowerShell to its Ctrl+L nudge at an empty prompt', () => {
    const repaint = { requestRepaint: vi.fn() }
    repaintAfterScrollbackClear(repaint, 'win32', true)
    expect(repaint.requestRepaint).not.toHaveBeenCalled()
  })

  it('repaints Windows PowerShell away from an empty prompt, where the Ctrl+L nudge is skipped', () => {
    const repaint = { requestRepaint: vi.fn() }
    repaintAfterScrollbackClear(repaint, 'win32', false)
    expect(repaint.requestRepaint).toHaveBeenCalledOnce()
  })

  it('does nothing for a lone output plane with no program bound', () => {
    expect(() => repaintAfterScrollbackClear(undefined, 'darwin', false)).not.toThrow()
  })
})
