import { expect, it } from 'vitest'
import { nextTerminalFontSize } from './terminal-font-size-overrides'

it('preserves whole-pixel zoom for old settings and reverses half-pixel steps within limits', () => {
  expect(nextTerminalFontSize(10, 'in')).toBe(11)
  expect(nextTerminalFontSize(14, 'out', 1)).toBe(13)
  const larger = nextTerminalFontSize(10, 'in', 0.5)
  expect(larger).toBe(10.5)
  expect(nextTerminalFontSize(larger, 'out', 0.5)).toBe(10)
  expect(nextTerminalFontSize(31.75, 'in', 0.5)).toBe(32)
  expect(nextTerminalFontSize(8.25, 'out', 0.5)).toBe(8)
})
