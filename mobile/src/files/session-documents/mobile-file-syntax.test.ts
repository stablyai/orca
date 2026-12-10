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
      (_, i) => `export const value_${i}: number = compute(${i}, "item-${i}")`
    ).join('\n')
    const result = highlightMobileCode(denseTs, 'typescript')
    expect(result.highlighted).toBe(true)
    expect(result.segments.length).toBeLessThanOrEqual(3_000)
    expect(result.segments.some((s) => s.kind === 'keyword')).toBe(true)
    expect(result.segments.map((s) => s.text).join('')).toBe(denseTs)

    // No line should be half-coloured at the segment budget cut-off.
    const doc = createMobileFilePreviewDocument('large.ts', denseTs)
    let firstPlainLine = -1
    for (let i = 0; i < doc.lineCount; i += 1) {
      const segs = doc.getLine(i).segments
      const hasKeyword = segs.some((s) => s.kind === 'keyword')
      expect(hasKeyword).toBe(segs.some((s) => s.kind === 'string'))
      if (!hasKeyword && firstPlainLine === -1) {
        firstPlainLine = i
      }
    }
    expect(firstPlainLine).toBeGreaterThan(200)
  })

  it('clips oversized and tab-heavy lines within surrogate-safe character and visual column budgets', () => {
    const line = `${'a'.repeat(MAX_MOBILE_CODE_LINE_DISPLAY_CHARS - 1)}😀${'b'.repeat(MOBILE_CODE_LINE_EXPAND_STEP_CHARS + 500)}`
    const segments = [{ kind: 'plain' as const, text: line }]
    const initial = clipMobileCodeLineSegments(line, segments)
    expect(initial.truncated).toBe(true)
    expect(initial.segments[0]?.text.length).toBe(MAX_MOBILE_CODE_LINE_DISPLAY_CHARS - 1)

    const secondLimit = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS + MOBILE_CODE_LINE_EXPAND_STEP_CHARS
    const mid = clipMobileCodeLineSegments(line, segments, secondLimit)
    expect(mid.truncated).toBe(true)
    expect(mid.segments[0]?.text.length).toBe(secondLimit)

    const full = clipMobileCodeLineSegments(
      line,
      segments,
      secondLimit + MOBILE_CODE_LINE_EXPAND_STEP_CHARS
    )
    expect(full.truncated).toBe(false)
    expect(full.segments).toBe(segments)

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
