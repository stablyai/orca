import { describe, expect, it } from 'vitest'
import { createMobileFilePreviewDocument } from '../preview/mobile-file-preview-syntax'
import { highlightMobileCode } from './mobile-file-syntax'
import {
  clipMobileCodeLineSegments,
  computeExpandedCodeColumns,
  MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
  MAX_MOBILE_CODE_LINE_EXPANDED_CHARS,
  MOBILE_CODE_LINE_EXPAND_STEP_CHARS
} from './mobile-code-line-display'

describe('mobile file syntax highlighting and display clipping', () => {
  it('preserves prefix highlighting up to a newline boundary when a file exceeds the segment budget', () => {
    const denseTs = Array.from(
      { length: 1_200 },
      (_, index) => `export const value_${index}: number = compute(${index}, "item-${index}")`
    ).join('\n')

    const result = highlightMobileCode(denseTs, 'typescript')

    expect(result.highlighted).toBe(true)
    expect(result.segments.length).toBeLessThanOrEqual(3_000)
    expect(result.segments.some((segment) => segment.kind === 'keyword')).toBe(true)
    expect(result.segments.map((segment) => segment.text).join('')).toBe(denseTs)

    // No line should be half-coloured at the segment budget cut-off: every line is either fully highlighted or plain.
    const doc = createMobileFilePreviewDocument('large.ts', denseTs)
    let firstPlainLine = -1
    for (let index = 0; index < doc.lineCount; index += 1) {
      const segs = doc.getLine(index).segments
      const hasKeyword = segs.some((segment) => segment.kind === 'keyword')
      const hasString = segs.some((segment) => segment.kind === 'string')
      expect(hasKeyword).toBe(hasString)
      if (!hasKeyword && firstPlainLine === -1) {
        firstPlainLine = index
      }
    }
    expect(firstPlainLine).toBeGreaterThan(200)
  })

  it('clips oversized lines without splitting surrogate pairs and expands cleanly in chunks', () => {
    const line = `${'a'.repeat(MAX_MOBILE_CODE_LINE_DISPLAY_CHARS - 1)}😀${'b'.repeat(
      MOBILE_CODE_LINE_EXPAND_STEP_CHARS + 500
    )}`
    const segments = [{ kind: 'plain' as const, text: line }]

    const initial = clipMobileCodeLineSegments(line, segments)
    expect(initial.truncated).toBe(true)
    expect(initial.segments[0]?.text.length).toBe(MAX_MOBILE_CODE_LINE_DISPLAY_CHARS - 1)

    const secondChunkLimit = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS + MOBILE_CODE_LINE_EXPAND_STEP_CHARS
    const intermediate = clipMobileCodeLineSegments(line, segments, secondChunkLimit)
    expect(intermediate.truncated).toBe(true)
    expect(intermediate.segments[0]?.text.length).toBe(secondChunkLimit)

    const expanded = clipMobileCodeLineSegments(
      line,
      segments,
      secondChunkLimit + MOBILE_CODE_LINE_EXPAND_STEP_CHARS
    )
    expect(expanded.truncated).toBe(false)
    expect(expanded.segments).toBe(segments)

    // Tab-heavy lines must stay bounded by visual columns too (64k tabs cannot expand to 512k columns).
    const tabFlood = `${'\t'.repeat(MAX_MOBILE_CODE_LINE_EXPANDED_CHARS)}x`
    const tabClipped = clipMobileCodeLineSegments(
      tabFlood,
      [{ kind: 'plain', text: tabFlood }],
      MAX_MOBILE_CODE_LINE_EXPANDED_CHARS
    )
    expect(tabClipped.truncated).toBe(true)
    expect(tabClipped.segments[0]?.text.length).toBe(8_000)
    expect(
      computeExpandedCodeColumns(
        4_000,
        new Map([[0, MAX_MOBILE_CODE_LINE_EXPANDED_CHARS]]),
        () => tabFlood
      )
    ).toBe(MAX_MOBILE_CODE_LINE_EXPANDED_CHARS)
  })
})
