import { expect, it } from 'vitest'
import { isGeneratedTerminalQueryReply } from './terminal-query-provenance'

it('distinguishes a modified F3 key from an indistinguishable terminal reply', () => {
  const replyOrShiftF3 = '\x1b[1;2R'
  expect(isGeneratedTerminalQueryReply(replyOrShiftF3, false)).toBe(true)
  expect(isGeneratedTerminalQueryReply(replyOrShiftF3, true)).toBe(false)
})
