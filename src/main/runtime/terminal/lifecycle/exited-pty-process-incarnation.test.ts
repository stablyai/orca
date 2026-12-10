import { describe, expect, it } from 'vitest'
import { exitedPtyProcessIncarnation } from './exited-pty-process-incarnation'

const ended = { ptyId: 'pty-1', incarnationId: 'inc-1', connected: false }

describe('exitedPtyProcessIncarnation', () => {
  it("answers only for an ended PTY's own record", () => {
    expect(exitedPtyProcessIncarnation(ended, false)).toBe('pty-1:inc-1')
    // Each of these must resolve through the handle instead.
    expect(exitedPtyProcessIncarnation({ ...ended, connected: true }, false)).toBeUndefined()
    expect(exitedPtyProcessIncarnation({ ...ended, incarnationId: null }, false)).toBeUndefined()
    expect(exitedPtyProcessIncarnation(ended, true)).toBeUndefined()
    expect(exitedPtyProcessIncarnation(undefined, false)).toBeUndefined()
  })
})
