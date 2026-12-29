// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensurePierreHighlightsLoaded } from '../syntax-highlighting/pierre-highlights-loader'
import type { Root } from 'hast'
import {
  highlightMarkdownCodeIndex,
  rehypePierreHighlight,
  supportsMarkdownCodeCssHighlights
} from './markdown-code-highlight'
import { createMarkdownCodeCssHighlightController } from './markdown-code-css-highlights'
import {
  clearOwnerCodeHighlightRanges,
  resolveVisibleCodeBlockWindow,
  setOwnerCodeHighlightRanges
} from './markdown-code-highlight-ranges'

class FakeStaticRange {
  readonly startContainer: Node
  readonly startOffset: number
  readonly endContainer: Node
  readonly endOffset: number
  readonly collapsed: boolean

  constructor(init: StaticRangeInit) {
    this.startContainer = init.startContainer
    this.startOffset = init.startOffset
    this.endContainer = init.endContainer
    this.endOffset = init.endOffset
    this.collapsed =
      init.startContainer === init.endContainer && init.startOffset === init.endOffset
  }
}

class FakeHighlight extends Set<AbstractRange> {
  priority = 0
}

function makeRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 600,
    width: 600,
    height,
    toJSON: () => ({})
  }
}

function sliceStaticRange(range: StaticRange, container: HTMLElement): string {
  const domRange = document.createRange()
  domRange.setStart(range.startContainer, range.startOffset)
  domRange.setEnd(range.endContainer, range.endOffset)
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    throw new Error('Range outside container')
  }
  return domRange.toString()
}

describe('markdown-code-highlight-ranges', () => {
  let prevCss: typeof globalThis.CSS | undefined
  let prevHighlight: typeof globalThis.Highlight | undefined
  let prevStaticRange: typeof globalThis.StaticRange | undefined
  let registry: Map<string, FakeHighlight>

  beforeAll(async () => {
    const require = createRequire(import.meta.url)
    const wasmPath = require.resolve('@pierre/highlights/highlights.wasm')
    const wasmBytes = await readFile(wasmPath)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(wasmBytes, {
          status: 200,
          headers: { 'content-type': 'application/wasm' }
        })
    )
    try {
      await ensurePierreHighlightsLoaded()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  beforeEach(() => {
    prevCss = globalThis.CSS
    prevHighlight = globalThis.Highlight
    prevStaticRange = globalThis.StaticRange
    registry = new Map<string, FakeHighlight>()
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      writable: true,
      value: { highlights: registry }
    })
    Object.defineProperty(globalThis, 'Highlight', {
      configurable: true,
      writable: true,
      value: FakeHighlight
    })
    Object.defineProperty(globalThis, 'StaticRange', {
      configurable: true,
      writable: true,
      value: FakeStaticRange
    })
  })

  afterEach(() => {
    if (prevCss === undefined) {
      Reflect.deleteProperty(globalThis, 'CSS')
    } else {
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: prevCss
      })
    }
    if (prevHighlight === undefined) {
      Reflect.deleteProperty(globalThis, 'Highlight')
    } else {
      Object.defineProperty(globalThis, 'Highlight', {
        configurable: true,
        writable: true,
        value: prevHighlight
      })
    }
    if (prevStaticRange === undefined) {
      Reflect.deleteProperty(globalThis, 'StaticRange')
    } else {
      Object.defineProperty(globalThis, 'StaticRange', {
        configurable: true,
        writable: true,
        value: prevStaticRange
      })
    }
  })

  it('aligns UTF-16 offsets across CRLF line endings, surrogate-pair emoji, and split text nodes', () => {
    const line1 = 'const emoji = "🚀"'
    const line2 = 'const total = 42'
    const line3 = 'return emoji + total'
    const code = `${line1}\r\n${line2}\r\n${line3}`

    const index = highlightMarkdownCodeIndex('typescript', code)
    expect(index).not.toBeNull()
    expect(index!.lineCount).toBe(3)
    expect(Array.from(index!.lineStarts)).toEqual([
      0,
      line1.length + 2,
      line1.length + 2 + line2.length + 2
    ])

    const singleNodeCode = document.createElement('code')
    singleNodeCode.textContent = code
    const { entry: singleWindow } = resolveVisibleCodeBlockWindow({
      element: singleNodeCode,
      language: 'typescript',
      code,
      index: index!,
      rect: makeRect(0, 60),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    })

    const singleSlices = Array.from(singleWindow.ranges.values())
      .flat()
      .map((range) => sliceStaticRange(range, singleNodeCode))
    const trimmedSlices = singleSlices.map((slice) => slice.trim())

    expect(trimmedSlices).toContain('const')
    expect(trimmedSlices).toContain('"🚀"')
    expect(trimmedSlices).toContain('42')
    expect(trimmedSlices).toContain('return')
    expect(trimmedSlices).toContain('emoji')
    expect(trimmedSlices).toContain('total')
    for (const slice of singleSlices) {
      expect(slice.trim().length).toBeGreaterThan(0)
      expect(slice).not.toContain('\r')
      expect(slice).not.toContain('\n')
    }

    const splitCode = document.createElement('code')
    const splitAt = code.indexOf('🚀') + 1
    splitCode.append(
      document.createTextNode(code.slice(0, splitAt)),
      document.createTextNode(code.slice(splitAt))
    )
    const { entry: splitWindow } = resolveVisibleCodeBlockWindow({
      element: splitCode,
      language: 'typescript',
      code,
      index: index!,
      rect: makeRect(0, 60),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    })

    const splitSlices = Array.from(splitWindow.ranges.values())
      .flat()
      .map((range) => sliceStaticRange(range, splitCode))

    expect(splitSlices).toEqual(singleSlices)

    // Replacing a descendant text node with identical text invalidates cached StaticRanges.
    const replacedTail = document.createTextNode(code.slice(splitAt))
    splitCode.replaceChild(replacedTail, splitCode.lastChild!)
    const afterReplace = resolveVisibleCodeBlockWindow({
      element: splitCode,
      language: 'typescript',
      code,
      index: index!,
      rect: makeRect(0, 60),
      viewTop: 0,
      viewBottom: 600,
      cached: splitWindow,
      sameSource: true
    })
    expect(afterReplace.reused).toBe(false)
    expect(
      Array.from(afterReplace.entry.ranges.values())
        .flat()
        .map((range) => sliceStaticRange(range, splitCode))
    ).toEqual(singleSlices)
  })

  it('windows tall code blocks to visible lines and reuses cached windows within hysteresis', () => {
    const totalLines = 600
    const lines = Array.from({ length: totalLines }, (_, i) => `const value${i} = ${i}`)
    const code = lines.join('\n')
    const index = highlightMarkdownCodeIndex('typescript', code)!
    const codeEl = document.createElement('code')
    codeEl.textContent = code

    // 600 lines * 20px = 12,000px tall block; viewport shows lines ~200..230 (y: 4000..4600).
    const first = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(-4000, 12_000),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    })

    expect(first.reused).toBe(false)
    expect(first.entry.startLine).toBeGreaterThan(100)
    expect(first.entry.endLine).toBeLessThan(350)
    const totalRanges = Array.from(first.entry.ranges.values()).reduce(
      (sum, bucket) => sum + bucket.length,
      0
    )
    expect(totalRanges).toBeGreaterThan(0)
    expect(totalRanges).toBeLessThan(index.runStarts.length)

    // Small 40px scroll stays within hysteresis and reuses the cached window without reallocating.
    const smallScroll = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(-4040, 12_000),
      viewTop: 0,
      viewBottom: 600,
      cached: first.entry,
      sameSource: true
    })
    expect(smallScroll.reused).toBe(true)
    expect(smallScroll.entry).toBe(first.entry)

    // Large scroll moves outside hysteresis and computes a new window.
    const bigScroll = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(-9000, 12_000),
      viewTop: 0,
      viewBottom: 600,
      cached: first.entry,
      sameSource: true
    })
    expect(bigScroll.reused).toBe(false)
    expect(bigScroll.entry.startLine).toBeGreaterThan(first.entry.endLine)
  })

  it('uses measured line rects for non-uniform wrapped line heights', () => {
    const totalLines = 300
    const lines = Array.from({ length: totalLines }, (_, i) => `const row_${i} = ${i}`)
    const code = lines.join('\n')
    const index = highlightMarkdownCodeIndex('typescript', code)!
    const codeEl = document.createElement('code')
    codeEl.textContent = code

    // First 50 lines wrap to 100px each (0..5000px); remaining 250 lines are 20px each (5000..10000px).
    // Uniform estimation for y=5100..5300 would pick line ~153, whereas measured rects map to lines 55..65.
    const scrollOffset = 5100
    const lineTop = (lineIndex: number): number =>
      (lineIndex < 50 ? lineIndex * 100 : 5000 + (lineIndex - 50) * 20) - scrollOffset
    const lineHeight = (lineIndex: number): number => (lineIndex < 50 ? 100 : 20)

    const rectSpy = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Range
    ) {
      const offset = this.startOffset
      let lo = 0
      let hi = index.lineCount - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (index.lineStarts[mid]! <= offset) {
          lo = mid
        } else {
          hi = mid - 1
        }
      }
      return makeRect(lineTop(lo), lineHeight(lo))
    })

    try {
      const resolved = resolveVisibleCodeBlockWindow({
        element: codeEl,
        language: 'typescript',
        code,
        index,
        rect: makeRect(-scrollOffset, 10_000),
        viewTop: 0,
        viewBottom: 200,
        cached: undefined,
        sameSource: false
      })
      const slices = Array.from(resolved.entry.ranges.values())
        .flat()
        .map((range) => sliceStaticRange(range, codeEl).trim())

      expect(slices).toContain('row_55')
      expect(slices).toContain('row_64')
      expect(slices).not.toContain('row_155')
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('prioritizes visible lines over offscreen overscan when a dense block exceeds the range budget', () => {
    // 140 lines (<= FULL_BLOCK_MAX_LINES) with ~70+ runs/line -> >9,000 total runs (> 6,000 budget).
    const denseSuffix = Array.from({ length: 30 }, (_, k) => `k${k}: ${k}`).join(', ')
    const lines = Array.from({ length: 140 }, (_, i) => `const denseRow_${i} = { ${denseSuffix} }`)
    const code = lines.join('\n')
    const index = highlightMarkdownCodeIndex('typescript', code)!
    expect(index.runStarts.length).toBeGreaterThan(6_000)

    const codeEl = document.createElement('code')
    codeEl.textContent = code

    // Scroll to the bottom of the 140-line block (2800px tall; viewport shows lines ~120..139).
    const bottomWindow = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(-2400, 2800),
      viewTop: 0,
      viewBottom: 400,
      cached: undefined,
      sameSource: false
    })
    const bottomSlices = Array.from(bottomWindow.entry.ranges.values())
      .flat()
      .map((range) => sliceStaticRange(range, codeEl).trim())

    expect(bottomSlices).toContain('denseRow_125')
    expect(bottomSlices).toContain('denseRow_139')
    expect(bottomWindow.entry.startLine).toBeGreaterThan(0)

    // Re-evaluating the same budget-limited viewport reuses cached ranges instead of rebuilding.
    const sameBottomWindow = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(-2400, 2800),
      viewTop: 0,
      viewBottom: 400,
      cached: bottomWindow.entry,
      sameSource: true
    })
    expect(sameBottomWindow.reused).toBe(true)
    expect(sameBottomWindow.entry).toBe(bottomWindow.entry)

    // Scrolling back to the top invalidates the cache because startLine reflects actual built lines.
    const topWindow = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(0, 2800),
      viewTop: 0,
      viewBottom: 400,
      cached: bottomWindow.entry,
      sameSource: true
    })
    expect(topWindow.reused).toBe(false)
    const topSlices = Array.from(topWindow.entry.ranges.values())
      .flat()
      .map((range) => sliceStaticRange(range, codeEl).trim())
    expect(topSlices).toContain('denseRow_0')
    expect(topSlices).toContain('denseRow_10')
  })

  it('shares highlight buckets incrementally across owners and cleans up empty buckets', () => {
    const codeA = 'const alpha = 1'
    const codeB = 'const beta = 2'
    const indexA = highlightMarkdownCodeIndex('typescript', codeA)!
    const indexB = highlightMarkdownCodeIndex('typescript', codeB)!

    const elA = document.createElement('code')
    elA.textContent = codeA
    const elB = document.createElement('code')
    elB.textContent = codeB

    const bucketsA = resolveVisibleCodeBlockWindow({
      element: elA,
      language: 'typescript',
      code: codeA,
      index: indexA,
      rect: makeRect(0, 20),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    }).entry.ranges
    const bucketsB = resolveVisibleCodeBlockWindow({
      element: elB,
      language: 'typescript',
      code: codeB,
      index: indexB,
      rect: makeRect(0, 20),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    }).entry.ranges

    const sharedStyleId = Array.from(bucketsA.keys()).find((id) => bucketsB.has(id))
    expect(sharedStyleId).toBeDefined()
    const bucketName = `orca-code-hl-${sharedStyleId!}`

    const ownerA = Symbol('owner-a')
    const ownerB = Symbol('owner-b')

    setOwnerCodeHighlightRanges(ownerA, bucketsA)
    const highlightAfterA = registry.get(bucketName)
    expect(highlightAfterA).toBeDefined()
    expect(highlightAfterA!.priority).toBe(-1)
    const ownerACount = bucketsA.get(sharedStyleId!)!.length
    expect(highlightAfterA!.size).toBe(ownerACount)

    setOwnerCodeHighlightRanges(ownerB, bucketsB)
    const highlightAfterB = registry.get(bucketName)
    expect(highlightAfterB).toBe(highlightAfterA)
    const ownerBCount = bucketsB.get(sharedStyleId!)!.length
    expect(highlightAfterB!.size).toBe(ownerACount + ownerBCount)

    // Updating owner A replaces only owner A's ranges and preserves owner B's ranges.
    const nextElA = document.createElement('code')
    const nextCodeA = 'const alpha = 1; const gamma = 3'
    nextElA.textContent = nextCodeA
    const nextIndexA = highlightMarkdownCodeIndex('typescript', nextCodeA)!
    const nextBucketsA = resolveVisibleCodeBlockWindow({
      element: nextElA,
      language: 'typescript',
      code: nextCodeA,
      index: nextIndexA,
      rect: makeRect(0, 20),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    }).entry.ranges

    setOwnerCodeHighlightRanges(ownerA, nextBucketsA)
    const nextOwnerACount = nextBucketsA.get(sharedStyleId!)?.length ?? 0
    expect(registry.get(bucketName)).toBe(highlightAfterA)
    expect(highlightAfterA!.size).toBe(nextOwnerACount + ownerBCount)
    for (const range of bucketsA.get(sharedStyleId!)!) {
      expect(highlightAfterA!.has(range)).toBe(false)
    }
    for (const range of bucketsB.get(sharedStyleId!)!) {
      expect(highlightAfterA!.has(range)).toBe(true)
    }

    clearOwnerCodeHighlightRanges(ownerA)
    expect(registry.get(bucketName)).toBe(highlightAfterA)
    expect(highlightAfterA!.size).toBe(ownerBCount)
    for (const range of bucketsB.get(sharedStyleId!)!) {
      expect(highlightAfterA!.has(range)).toBe(true)
    }

    clearOwnerCodeHighlightRanges(ownerB)
    expect(registry.has(bucketName)).toBe(false)
    expect(registry.size).toBe(0)
  })

  it('highlights mermaid for editable code blocks while rehypePierreHighlight skips it for preview diagrams', () => {
    const code = 'graph TD\n  A[Start] --> B[End]'
    const index = highlightMarkdownCodeIndex('mermaid', code)
    expect(index).not.toBeNull()
    expect(index!.runStarts.length).toBeGreaterThan(0)

    // Fallback DOM-span path must leave preview mermaid blocks as plain text for MermaidBlock.
    Reflect.deleteProperty(globalThis, 'CSS')
    const tree: Root = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'pre',
          properties: {},
          children: [
            {
              type: 'element',
              tagName: 'code',
              properties: { className: ['language-mermaid'] },
              children: [{ type: 'text', value: code }]
            }
          ]
        }
      ]
    }
    rehypePierreHighlight()(tree)
    const pre = tree.children[0]
    expect(pre?.type).toBe('element')
    const codeNode = pre?.type === 'element' ? pre.children[0] : undefined
    expect(codeNode?.type).toBe('element')
    expect(codeNode?.type === 'element' ? codeNode.children : []).toEqual([
      { type: 'text', value: code }
    ])
  })

  it('scopes injected ::highlight() rules to markdown containers instead of document-wide selectors', () => {
    const code = 'const scoped = 1'
    const index = highlightMarkdownCodeIndex('typescript', code)!
    const codeEl = document.createElement('code')
    codeEl.textContent = code

    const ranges = resolveVisibleCodeBlockWindow({
      element: codeEl,
      language: 'typescript',
      code,
      index,
      rect: makeRect(0, 20),
      viewTop: 0,
      viewBottom: 600,
      cached: undefined,
      sameSource: false
    }).entry.ranges
    const owner = Symbol('scoped-style-owner')
    setOwnerCodeHighlightRanges(owner, ranges)
    try {
      const styleEl = document.head.querySelector<HTMLStyleElement>(
        'style[data-orca-code-highlights]'
      )
      expect(styleEl).not.toBeNull()
      const css = styleEl!.textContent ?? ''
      expect(css).toContain(':where(html.native-shell) .rich-markdown-editor::highlight(')
      expect(css).toContain(':where(html.native-shell.dark) .rich-markdown-editor::highlight(')
      expect(css).toContain(':where(html.web-shell) .markdown-light ::highlight(')
      // Must never emit unscoped ::highlight(...) or global .dark ::highlight(...) selectors.
      expect(css).not.toMatch(/(?:^|\n)::highlight\(/)
      expect(css).not.toMatch(/\.dark\s*::highlight\(/)
    } finally {
      clearOwnerCodeHighlightRanges(owner)
    }
  })

  it('clears CSS.highlights and falls back to DOM spans when Chromium accessibility activates', () => {
    const prevApi: unknown = Reflect.get(window, 'api')
    let emitAccessibilityChange: ((enabled: boolean) => void) | null = null
    const unsubscribeSpy = vi.fn()
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        ui: {
          isAccessibilitySupportEnabled: () => Promise.resolve(false),
          onAccessibilitySupportChanged: (cb: (enabled: boolean) => void) => {
            emitAccessibilityChange = cb
            return unsubscribeSpy
          }
        }
      }
    })

    const code = 'const count = 42'
    const codeEl = document.createElement('code')
    codeEl.textContent = code
    document.body.appendChild(codeEl)
    const rectSpy = vi.spyOn(codeEl, 'getBoundingClientRect').mockReturnValue(makeRect(0, 20))
    const controller = createMarkdownCodeCssHighlightController({
      getBlocks: () => [{ element: codeEl, language: 'typescript', readCode: () => code }],
      getScrollRoot: () => null
    })

    try {
      expect(supportsMarkdownCodeCssHighlights()).toBe(true)
      controller.syncNow(true)
      expect(registry.size).toBeGreaterThan(0)
      expect(emitAccessibilityChange).not.toBeNull()

      // Simulate macOS/OS accessibility turning on after startup.
      emitAccessibilityChange!(true)
      expect(supportsMarkdownCodeCssHighlights()).toBe(false)
      expect(registry.size).toBe(0)

      // Fallback rehype plugin should now emit .orca-hl DOM spans instead of skipping.
      const tree: Root = {
        type: 'root',
        children: [
          {
            type: 'element',
            tagName: 'pre',
            properties: {},
            children: [
              {
                type: 'element',
                tagName: 'code',
                properties: { className: ['language-typescript'] },
                children: [{ type: 'text', value: code }]
              }
            ]
          }
        ]
      }
      rehypePierreHighlight()(tree)
      const pre = tree.children[0]
      const codeNode = pre?.type === 'element' ? pre.children[0] : undefined
      const children = codeNode?.type === 'element' ? codeNode.children : []
      expect(
        children.some(
          (child) =>
            child.type === 'element' &&
            child.tagName === 'span' &&
            Array.isArray(child.properties?.className) &&
            child.properties.className.includes('orca-hl')
        )
      ).toBe(true)
    } finally {
      controller.destroy()
      rectSpy.mockRestore()
      codeEl.remove()
      if (prevApi === undefined) {
        Reflect.deleteProperty(window, 'api')
      } else {
        Object.defineProperty(window, 'api', {
          configurable: true,
          writable: true,
          value: prevApi
        })
      }
      // Reset module-scoped accessibility flag after restoring window.api.
      expect(supportsMarkdownCodeCssHighlights()).toBe(true)
    }
  })
})
