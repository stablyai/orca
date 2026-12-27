// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensurePierreHighlightsLoaded } from '../syntax-highlighting/pierre-highlights-loader'
import { highlightMarkdownCodeIndex } from './markdown-code-highlight'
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
})
