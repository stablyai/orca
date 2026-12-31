import { describe, expect, it } from 'vitest'
import { createProgrammaticScrollMarks } from './programmatic-scroll-marks'

describe('createProgrammaticScrollMarks', () => {
  it('treats an out-of-range negative write as the browser-clamped top landing', () => {
    const marks = createProgrammaticScrollMarks()
    marks.mark(-30)
    expect(marks.hasPendingScrollOffset(0, 500)).toBe(true)
    expect(marks.consume(new Event('scroll'), 0, 500)).toBe(true)
    expect(marks.hasPendingScrollOffset(0, 500)).toBe(false)
  })

  it('still reports a user scroll to the top as unmarked when the pending write was positive', () => {
    const marks = createProgrammaticScrollMarks()
    marks.mark(100)
    expect(marks.hasPendingScrollOffset(0, 500)).toBe(false)
    expect(marks.consume(new Event('scroll'), 0, 500)).toBe(false)
  })
})
