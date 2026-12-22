// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildTspDocTextMap,
  resolveTspDocQuoteAt,
  tspDocQuoteForRange,
  tspDocRangeForSource,
  tspDocSourceOffsetAt
} from './tsp-doc-source-map'

const SOURCE = '## Goal\n\nShip **hi** now.\n\n1. Say hi to `hello.txt` today.\n'

/** A word group as the chat markdown draws it: its text at its source offset. */
const group = (text: string, after = text): string =>
  `<span data-word-group="" data-fade-start="${SOURCE.indexOf(text, SOURCE.indexOf(after))}">${text}</span>`

/** The rendered form of SOURCE, with a code-copy label the source does not have. */
function renderSource(groups: { goal?: string } = {}): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = [
    `<h2>${groups.goal ?? group('Goal')}</h2>`,
    `<p>${group('Ship ')}<strong>${group('hi', '**hi')}</strong>${group(' now.')}</p>`,
    `<ol><li>${group('Say hi to ')}<code>hello.txt</code>${group(' today.')}<button>Copy</button></li></ol>`
  ].join('\n')
  document.body.append(root)
  return root
}

/** The DOM point `delta` chars into the `nth` rendered occurrence of `needle`. */
function point(root: HTMLElement, needle: string, nth = 0, delta = 0): [Node, number] {
  const { texts, starts } = buildTspDocTextMap(root, SOURCE)
  const rendered = texts.map((text) => text.data).join('')
  let at = -1
  for (let i = 0; i <= nth; i++) {
    at = rendered.indexOf(needle, at + 1)
  }
  const index = at + delta
  const k = starts.findLastIndex((start) => start <= index)
  return [texts[k], index - starts[k]]
}

function rangeOver(from: [Node, number], to: [Node, number]): Range {
  const range = document.createRange()
  range.setStart(...from)
  range.setEnd(...to)
  return range
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('tspDocQuoteForRange', () => {
  it('quotes the source behind a selection that crosses inline markup', () => {
    const root = renderSource()
    const range = rangeOver(point(root, 'Ship'), point(root, 'now', 0, 3))
    expect(range.toString()).toBe('Ship hi now')
    expect(tspDocQuoteForRange(root, SOURCE, range)).toEqual({
      quote: 'Ship **hi** now',
      at: SOURCE.indexOf('Ship')
    })
  })

  it('anchors a repeated word at the occurrence that was selected', () => {
    const root = renderSource()
    // The first rendered `hi` is inside `Ship`, the second is bold.
    const range = rangeOver(point(root, 'hi', 2), point(root, 'hi', 2, 2))
    expect(tspDocQuoteForRange(root, SOURCE, range)).toEqual({
      quote: 'hi',
      at: SOURCE.indexOf('Say hi') + 4
    })
  })

  it('maps text outside word groups (inline code) literally', () => {
    const root = renderSource()
    const range = rangeOver(point(root, 'to hello'), point(root, 'hello.txt', 0, 5))
    expect(tspDocQuoteForRange(root, SOURCE, range)).toEqual({
      quote: 'to `hello',
      at: SOURCE.indexOf('to `hello')
    })
  })

  it('trims whitespace and ignores rendered-only text at the edges', () => {
    const root = renderSource()
    const range = rangeOver(point(root, ' today'), point(root, 'Copy', 0, 4))
    expect(tspDocQuoteForRange(root, SOURCE, range)).toEqual({
      quote: 'today.',
      at: SOURCE.indexOf('today.')
    })
  })

  it('falls back to the first occurrence when the selection maps to no source', () => {
    // Rendered-only text (a badge before the heading) that the source also holds further on.
    const root = renderSource({ goal: `<span>Say</span>${group('Goal')}` })
    const range = rangeOver(point(root, 'Say'), point(root, 'Say', 0, 3))
    expect(tspDocQuoteForRange(root, SOURCE, range)).toEqual({
      quote: 'Say',
      at: SOURCE.indexOf('Say')
    })
  })

  it('returns nothing for a blank selection', () => {
    const root = renderSource()
    const range = rangeOver(point(root, ' now'), point(root, ' now', 0, 1))
    expect(tspDocQuoteForRange(root, SOURCE, range)).toBeUndefined()
  })
})

describe('tspDocRangeForSource', () => {
  it('draws a source span over the rendered text, markup excluded', () => {
    const root = renderSource()
    const map = buildTspDocTextMap(root, SOURCE)
    const at = SOURCE.indexOf('**hi** now')
    expect(tspDocRangeForSource(map, at, at + '**hi** now'.length)?.toString()).toBe('hi now')
    const code = SOURCE.indexOf('`hello.txt` today')
    expect(tspDocRangeForSource(map, code, code + 17)?.toString()).toBe('hello.txt today')
    expect(tspDocRangeForSource(map, 0, 3)).toBeUndefined()
  })

  it('places a double-click caret at the source offset of the point', () => {
    const root = renderSource()
    const [node, offset] = point(root, 'hello.txt', 0, 2)
    expect(tspDocSourceOffsetAt(root, SOURCE, node, offset)).toBe(SOURCE.indexOf('llo.txt'))
  })
})

describe('resolveTspDocQuoteAt', () => {
  it('keeps `at` when the quote is there, else finds its first occurrence', () => {
    expect(resolveTspDocQuoteAt(SOURCE, 'hi', SOURCE.indexOf('Say hi') + 4)).toBe(
      SOURCE.indexOf('Say hi') + 4
    )
    expect(resolveTspDocQuoteAt(SOURCE, 'hi', 0)).toBe(SOURCE.indexOf('hi'))
    expect(resolveTspDocQuoteAt(SOURCE, 'gone', 3)).toBe(-1)
  })
})
