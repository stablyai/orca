import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LegacyRelayReattachRepaint } from './legacy-relay-reattach-repaint'

describe('LegacyRelayReattachRepaint', () => {
  let resizes: [string, number, number][]
  let live: Set<string>
  let repaint: LegacyRelayReattachRepaint

  beforeEach(() => {
    vi.useFakeTimers()
    resizes = []
    live = new Set(['pty-a', 'pty-b'])
    repaint = new LegacyRelayReattachRepaint(
      (ptyId, cols, rows) => resizes.push([ptyId, cols, rows]),
      (ptyId) => live.has(ptyId)
    )
  })

  afterEach(() => vi.useRealTimers())

  it('redraws a reattached program one row smaller and back at its known size', () => {
    repaint.noteResize('pty-a', 120, 40)
    repaint.afterReattach('pty-a')
    expect(resizes).toEqual([['pty-a', 120, 39]])
    vi.runAllTimers()
    expect(resizes).toEqual([
      ['pty-a', 120, 39],
      ['pty-a', 120, 40]
    ])
  })

  it("waits for the viewer's first resize when the size is not known yet, and redraws once", () => {
    repaint.afterReattach('pty-a')
    expect(resizes).toEqual([])
    repaint.noteResize('pty-a', 80, 24)
    vi.runAllTimers()
    repaint.noteResize('pty-a', 80, 24)
    vi.runAllTimers()
    expect(resizes).toEqual([
      ['pty-a', 80, 23],
      ['pty-a', 80, 24]
    ])
  })

  it('lets a real resize own the grid and never restores onto a gone or forgotten terminal', () => {
    repaint.noteResize('pty-a', 100, 30)
    repaint.afterReattach('pty-a')
    repaint.noteResize('pty-a', 90, 30)
    vi.runAllTimers()
    // The viewer's own resize is forwarded by the caller; the nudge does not undo it.
    expect(resizes).toEqual([['pty-a', 100, 29]])

    repaint.noteResize('pty-b', 100, 30)
    repaint.afterReattach('pty-b')
    live.delete('pty-b')
    vi.runAllTimers()
    expect(resizes.filter(([ptyId]) => ptyId === 'pty-b')).toEqual([['pty-b', 100, 29]])

    repaint.afterReattach('pty-c')
    repaint.forget('pty-c')
    repaint.noteResize('pty-c', 80, 24)
    expect(resizes.filter(([ptyId]) => ptyId === 'pty-c')).toEqual([])
  })
})
