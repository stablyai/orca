import { describe, expect, it } from 'vitest'
import {
  createPreviewHighlightScheduler,
  visibleHighlightBlockRange
} from '../preview/mobile-file-preview-highlight-blocks'
import {
  createMobileFilePreviewDocument,
  PREVIEW_HIGHLIGHT_BLOCK_LINES
} from '../preview/mobile-file-preview-syntax'
import {
  highlightMobileCode,
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from './mobile-file-syntax'
import {
  clipMobileCodeLineSegments,
  computeExpandedCodeColumns,
  MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
  MAX_MOBILE_CODE_LINE_EXPANDED_CHARS,
  MOBILE_CODE_LINE_EXPAND_STEP_CHARS
} from './mobile-code-line-display'

describe('mobile file syntax highlighting and display clipping', () => {
  it.each([
    ['View.m', '@interface Foo : NSObject\n@end\n', { text: '@interface', kind: 'keyword' }],
    [
      'App.vue',
      '<template><div class="card"></div></template>\n',
      { text: '"card"', kind: 'string' }
    ],
    ['Card.svelte', '<div class="card"></div>\n', { text: '"card"', kind: 'string' }],
    ['Page.astro', '<div class="card"></div>\n', { text: '"card"', kind: 'string' }],
    ['Index.cshtml', '<div class="card"></div>\n', { text: '"card"', kind: 'string' }],
    ['row.hbs', '<div class="card"></div>\n', { text: '"card"', kind: 'string' }],
    ['page.liquid', '<div class="card"></div>\n', { text: '"card"', kind: 'string' }],
    ['base.twig', '<div class="card"></div>\n', { text: '"card"', kind: 'string' }],
    ['Index.ets', 'export const count: number = 1\n', { text: 'export', kind: 'keyword' }],
    ['types.d.ets', 'export type Name = string\n', { text: 'export', kind: 'keyword' }],
    ['page.j2', '<div class="card">{{ name }}</div>\n', { text: '"card"', kind: 'string' }],
    ['page.jinja', '<div class="card">{{ name }}</div>\n', { text: '"card"', kind: 'string' }],
    ['page.jinja2', '<div class="card">{{ name }}</div>\n', { text: '"card"', kind: 'string' }],
    ['Dockerfile', '# base\nRUN echo "ready"\n', { text: '# base', kind: 'comment' }],
    ['Dockerfile.dev', '# base\nRUN echo "ready"\n', { text: '# base', kind: 'comment' }]
  ] as const)('highlights %s', (filePath, source, token) => {
    const result = highlightMobileCode(source, resolveMobileSyntaxLanguage(filePath))
    expect(result.highlighted).toBe(true)
    expect(result.segments.map((segment) => segment.text).join('')).toBe(source)
    expect(result.segments).toContainEqual(token)
  })

  it.each(['src/Модуль.BSL', 'scripts/build.os'])('highlights %s in the file preview', (path) => {
    const lines = ['Процедура Выполнить()', '  Сообщить("Готово");', 'КонецПроцедуры']
    const doc = createMobileFilePreviewDocument(path, lines.join('\n'), 'plaintext')

    expect(doc.getLine(0).highlighted).toBe(false)
    expect(doc.highlightBlock(0)).toBe(true)
    expect(doc.getLine(0).segments).toContainEqual({
      text: lines[0],
      kind: 'function'
    })
    expect(doc.getLine(1).segments).toContainEqual({ text: '"Готово"', kind: 'string' })
    expect(
      lines.map((_, i) =>
        doc
          .getLine(i)
          .segments.map((segment) => segment.text)
          .join('')
      )
    ).toEqual(lines)
  })

  it.each(['1c', 'bsl', 'onescript', 'os'])(
    'uses the same grammar for %s code fences',
    (language) => {
      const result = highlightMobileCode('Если Истина Тогда', language)
      expect(result.highlighted).toBe(true)
      expect(result.segments).toContainEqual({ text: 'Если', kind: 'keyword' })
    }
  )

  it('highlights OneScript in a mobile diff', () => {
    const line = { kind: 'add', text: 'Если Истина Тогда' }
    const [result] = highlightMobileDiffLines([line], resolveMobileSyntaxLanguage('script.os'))
    expect(result?.highlighted).toBe(true)
    expect(result?.segments).toContainEqual({ text: 'Если', kind: 'keyword' })
    expect(result?.segments.map((segment) => segment.text).join('')).toBe(line.text)
  })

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
  })

  it('highlights blocks past the old 2,500-line / 48 KB cap on demand and isolates oversized lines without starving neighbors', () => {
    const largeTs = Array.from(
      { length: 3_850 },
      (_, i) => `export const value_${i}: number = compute(${i}, "item-${i}")`
    ).join('\n')
    const doc = createMobileFilePreviewDocument('large.ts', largeTs)
    expect(doc.lineCount).toBe(3_850)
    expect(doc.blockCount).toBe(Math.ceil(3_850 / PREVIEW_HIGHLIGHT_BLOCK_LINES))

    // Initial state is plain across the whole file so first paint does zero lexing.
    expect(doc.getLine(0).highlighted).toBe(false)
    expect(doc.getLine(3_849).highlighted).toBe(false)

    // Highlighting only the last block leaves block 0 untouched and colors line 3,850 losslessly.
    const lastBlock = doc.blockCount - 1
    expect(doc.highlightBlock(lastBlock)).toBe(true)
    expect(doc.getLine(0).highlighted).toBe(false)
    const lastRow = doc.getLine(3_849)
    expect(lastRow.highlighted).toBe(true)
    expect(lastRow.segments.some((s) => s.kind === 'keyword')).toBe(true)
    expect(lastRow.segments.some((s) => s.kind === 'string')).toBe(true)
    expect(lastRow.segments.map((s) => s.text).join('')).toBe(lastRow.text)

    // A 200 KB line at the top of a block must not starve normal lines in the same block.
    const hugeLine = `const blob = "${'x'.repeat(200_000)}";`
    const mixed = createMobileFilePreviewDocument(
      'bundle.ts',
      `${hugeLine}\nexport const afterHuge = "ok"\nreturn afterHuge`
    )
    expect(mixed.highlightBlock(0)).toBe(true)
    expect(mixed.getLine(0).segments.some((s) => s.kind === 'keyword')).toBe(true)
    expect(
      mixed
        .getLine(0)
        .segments.map((s) => s.text)
        .join('')
    ).toBe(hugeLine)
    expect(mixed.getLine(1).segments.some((s) => s.kind === 'keyword')).toBe(true)
    expect(mixed.getLine(1).segments.some((s) => s.kind === 'string')).toBe(true)
    expect(mixed.getLine(2).segments.some((s) => s.kind === 'keyword')).toBe(true)
  })

  it('preserves multi-line constructs crossing block boundaries within the 48 KB / 2,500-line prefix even on larger files', () => {
    const pad = Array.from(
      { length: PREVIEW_HIGHLIGHT_BLOCK_LINES - 2 },
      (_, i) => `const v${i} = ${i}`
    ).join('\n')
    const tail = Array.from({ length: 2_600 }, (_, i) => `export const t${i} = ${i}`).join('\n')
    const largeWithCrossBoundaryComment = `${pad}\n/**\n * don't break in as "Not a Contribution."\n * across block boundary\n */\nexport function afterComment() { return 42 }\n${tail}`
    const doc = createMobileFilePreviewDocument('large-cross.ts', largeWithCrossBoundaryComment)
    expect(doc.highlightBlock(0)).toBe(true)
    expect(doc.isBlockHighlighted(1)).toBe(true)
    expect(doc.getLine(PREVIEW_HIGHLIGHT_BLOCK_LINES).segments).toEqual([
      { kind: 'comment', text: ' * across block boundary' }
    ])
    const afterSegs = doc.getLine(PREVIEW_HIGHLIGHT_BLOCK_LINES + 2).segments
    expect(afterSegs.some((s) => s.kind === 'keyword')).toBe(true)
    expect(afterSegs.some((s) => s.kind === 'string')).toBe(false)
    // Lines past the 48 KB / 2,500-line prefix still highlight per block on demand.
    const lastBlock = doc.blockCount - 1
    expect(doc.isBlockHighlighted(lastBlock)).toBe(false)
    expect(doc.highlightBlock(lastBlock)).toBe(true)
    expect(doc.getLine(doc.lineCount - 1).segments.some((s) => s.kind === 'keyword')).toBe(true)
  })

  it('schedules visible blocks before overscan, skips intermediate blocks on fast scroll, settles idle, and cancels on dispose', () => {
    const largeTs = Array.from({ length: 3_850 }, (_, i) => `export const line_${i} = ${i}`).join(
      '\n'
    )
    const doc = createMobileFilePreviewDocument('large.ts', largeTs)
    const queue: (() => void)[] = []
    let canceled = 0
    let notifications = 0
    const scheduler = createPreviewHighlightScheduler(
      doc,
      () => {
        notifications += 1
      },
      {
        scheduleFrame: (cb) => {
          queue.push(cb)
          return () => {
            const i = queue.indexOf(cb)
            if (i !== -1) {
              queue.splice(i, 1)
              canceled += 1
            }
          }
        }
      }
    )

    const topRange = visibleHighlightBlockRange(doc, 0, 720, 8, 18)
    expect(topRange).toEqual({ startBlock: 0, endBlock: 0 })
    scheduler.setVisibleRange(topRange)
    expect(queue.length).toBe(1)

    // Tick 1 at top highlights the 48 KB prefix in one pass and settles idle.
    queue.shift()!()
    expect(doc.isBlockHighlighted(0)).toBe(true)
    expect(doc.isBlockHighlighted(1)).toBe(true)
    expect(notifications).toBe(1)
    expect(queue.length).toBe(0)

    // Jump past the 48 KB prefix to line 2,400 (block 37), then fast-scroll to line 3,500 before overscan 38 runs.
    const midRange = visibleHighlightBlockRange(doc, 8 + 2_400 * 18, 720, 8, 18)
    expect(midRange).toEqual({ startBlock: 37, endBlock: 38 })
    scheduler.setVisibleRange(midRange)
    queue.shift()!()
    expect(doc.isBlockHighlighted(37)).toBe(true)
    expect(doc.isBlockHighlighted(38)).toBe(false)

    const deepRange = visibleHighlightBlockRange(doc, 8 + 3_500 * 18, 720, 8, 18)
    expect(deepRange).toEqual({ startBlock: 54, endBlock: 55 })
    scheduler.setVisibleRange(deepRange)

    const order: number[] = []
    while (queue.length > 0) {
      const before = [38, 53, 54, 55, 56].filter((b) => doc.isBlockHighlighted(b))
      queue.shift()!()
      for (const b of [38, 53, 54, 55, 56]) {
        if (!before.includes(b) && doc.isBlockHighlighted(b)) {
          order.push(b)
        }
      }
    }
    expect(order).toEqual([54, 55, 56, 53])
    expect(doc.isBlockHighlighted(38)).toBe(false)
    expect(queue.length).toBe(0)

    // Dispose cancels any queued frame and stops further work.
    scheduler.setVisibleRange({ startBlock: 45, endBlock: 45 })
    expect(queue.length).toBe(1)
    scheduler.dispose()
    expect(canceled).toBe(1)
    expect(queue.length).toBe(0)
    expect(doc.isBlockHighlighted(45)).toBe(false)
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
