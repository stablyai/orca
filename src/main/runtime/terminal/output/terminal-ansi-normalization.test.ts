import { expect, it } from 'vitest'
import { normalizeTerminalChunk } from './terminal-ansi-normalization'

it('keeps charset reset bytes out of retained text across chunks', () => {
  const first = normalizeTerminalChunk('before\x1b(', '')
  expect(first).toEqual({ text: 'before', pendingAnsi: '\x1b(', hasVerticalControl: false })
  expect(normalizeTerminalChunk('Bafter', first.pendingAnsi).text).toBe('after')
})
