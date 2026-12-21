import { describe, expect, it } from 'vitest'
import { AcpOutputLoopGuard } from './acp-output-loop-guard'

describe('AcpOutputLoopGuard', () => {
  it('trips only after a quiet marker and five repeated request closes', () => {
    const guard = new AcpOutputLoopGuard()
    expect(guard.observe('turn-1', 'assistant', 'NO_REPLY')).toEqual({
      suppressed: false,
      newlyTripped: false
    })
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(4))).toEqual({
      suppressed: false,
      newlyTripped: false
    })
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n')).toEqual({
      suppressed: true,
      newlyTripped: true
    })
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(20))).toEqual({
      suppressed: true,
      newlyTripped: false
    })
  })

  it('does not trip normal turns or reasoning output', () => {
    const guard = new AcpOutputLoopGuard()
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(10)).suppressed).toBe(
      false
    )
    expect(
      guard.observe('turn-2', 'reasoning', `NO_REPLY${'</USER_REQUEST>\n'.repeat(10)}`).suppressed
    ).toBe(false)
  })

  it('keeps suppressing after a failed cancellation until turn.end, then resets', () => {
    const guard = new AcpOutputLoopGuard()
    const loop = `NO_REPLY${'</USER_REQUEST>\n'.repeat(5)}`
    const cancel = (): never => {
      throw new Error('cancel failed')
    }
    const first = guard.observe('turn-1', 'assistant', loop)
    expect(first).toEqual({
      suppressed: true,
      newlyTripped: true
    })
    expect(() => cancel()).toThrow('cancel failed')
    expect(guard.observe('turn-1', 'assistant', 'runaway output')).toEqual({
      suppressed: true,
      newlyTripped: false
    })
    guard.end('turn-1')
    expect(guard.observe('turn-1', 'assistant', 'normal output').suppressed).toBe(false)
  })

  it('handles split markers, split close tags, and large chunks without a tail scan', () => {
    const guard = new AcpOutputLoopGuard()
    expect(guard.observe('turn-1', 'assistant', 'x'.repeat(100_000)).suppressed).toBe(false)
    expect(guard.observe('turn-1', 'assistant', 'NO_REP').suppressed).toBe(false)
    expect(guard.observe('turn-1', 'assistant', 'LY</USER_RE').suppressed).toBe(false)
    expect(guard.observe('turn-1', 'assistant', 'QUEST>\n').suppressed).toBe(false)
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(3)).suppressed).toBe(
      false
    )
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n').newlyTripped).toBe(true)
  })
})
