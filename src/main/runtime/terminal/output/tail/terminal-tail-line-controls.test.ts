import { describe, expect, it } from 'vitest'
import { applyTerminalLineControls } from './terminal-tail-line-controls'

// The emoji's two UTF-16 halves sit at columns 4 and 5 (1-based ESC[nG).
const LINE = 'ab\u4e2d\u{1F642} done'

describe('applyTerminalLineControls', () => {
  it('erases the whole emoji when ESC[K lands on either half (#54245)', () => {
    expect(applyTerminalLineControls(`${LINE}\x1b[5G\x1b[K`).text).toBe('ab\u4e2d')
    expect(applyTerminalLineControls(`${LINE}\x1b[4G\x1b[1K`).text).toBe('      done')
  })

  it('blanks the other half of an emoji that a write lands on (#54245)', () => {
    expect(applyTerminalLineControls(`${LINE}\x1b[5Gx`).text).toBe('ab\u4e2d x done')
    expect(applyTerminalLineControls(`${LINE}\x1b[4Gx`).text).toBe('ab\u4e2dx  done')
  })
})
