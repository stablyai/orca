import { expect, it } from 'vitest'
import { buildMobileFilePreviewBlocks } from './mobile-file-preview-blocks'
import {
  MobileFilePreviewBlockHeights,
  restoreMobileFilePreviewBlockOffset
} from './mobile-file-preview-viewport'

it('preserves logical lines and targets a column in a wrapped line or the final empty line', () => {
  const longLine = 'x'.repeat(500_000) + 'e\u0301🐈'
  const content = 'one\r\n\r\n' + 'line\n'.repeat(10_001) + longLine + '\r\n'
  const { text, blocks, targetBlock, targetOffset } = buildMobileFilePreviewBlocks(
    content,
    { line: 10_004, column: 500_003 },
    false
  )

  expect(blocks.map(({ start, end }) => text.slice(start, end)).join('\n')).toBe(
    'one\n\n' + 'line\n'.repeat(10_001) + longLine + '\n'
  )
  expect(text.slice(blocks[targetBlock].start, blocks[targetBlock].end)).toBe(longLine)
  expect(text.slice(targetOffset, targetOffset + 2)).toBe('🐈')

  const eof = buildMobileFilePreviewBlocks(content, { line: 99_999, column: null }, false)
  expect(eof.targetOffset).toBe(eof.text.length)
  expect(eof.blocks[eof.targetBlock].end).toBe(eof.text.length)
})

it('keeps the restored scroll anchor inside a shrunken block without shifting valid offsets', () => {
  const previous = new MobileFilePreviewBlockHeights([0, 480, 960])
  const shrunk = previous.measure(0, 240)
  const unchangedBlock0 = previous.measure(1, 300)

  expect(restoreMobileFilePreviewBlockOffset(previous, shrunk, 300, 20)).toBe(220)
  expect(restoreMobileFilePreviewBlockOffset(previous, shrunk, 100, 20)).toBe(100)
  expect(restoreMobileFilePreviewBlockOffset(previous, unchangedBlock0, 470, 20)).toBe(470)
})
