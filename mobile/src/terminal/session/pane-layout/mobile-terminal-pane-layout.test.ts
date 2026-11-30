import { describe, expect, it } from 'vitest'
import { resolveTerminalPaneHandles, terminalPaneRect } from './mobile-terminal-pane-layout'

const IPAD_LANDSCAPE = { width: 1024, height: 768 }
const IPAD_PORTRAIT = { width: 810, height: 1080 }
const PHONE = { width: 390, height: 844 }
const LANDSCAPE_PHONE = { width: 844, height: 390 }

const rects = (count: number, frame: typeof PHONE, layout: 'auto' | 'side-by-side' | 'stacked') =>
  Array.from({ length: count }, (_, index) => terminalPaneRect(index, count, frame, layout, frame))

describe('terminalPaneRect', () => {
  it('gives a lone pane the whole frame', () => {
    expect(rects(1, IPAD_LANDSCAPE, 'auto')).toEqual([{ top: 0, left: 0, width: 1, height: 1 }])
  })

  it('tiles a landscape tablet: two beside, three or four as a grid, a short row stretched', () => {
    expect(rects(2, IPAD_LANDSCAPE, 'auto')).toEqual([
      { top: 0, left: 0, width: 0.5, height: 1 },
      { top: 0, left: 0.5, width: 0.5, height: 1 }
    ])
    expect(rects(3, IPAD_LANDSCAPE, 'auto')).toEqual([
      { top: 0, left: 0, width: 0.5, height: 0.5 },
      { top: 0, left: 0.5, width: 0.5, height: 0.5 },
      { top: 0.5, left: 0, width: 1, height: 0.5 }
    ])
    expect(rects(4, IPAD_LANDSCAPE, 'auto').map((rect) => rect.width)).toEqual([0.5, 0.5, 0.5, 0.5])
  })

  it('keeps a phone stacked, one pane per row, even turned sideways', () => {
    expect(rects(3, PHONE, 'auto')).toEqual([
      { top: 0, left: 0, width: 1, height: 1 / 3 },
      { top: 1 / 3, left: 0, width: 1, height: 1 / 3 },
      { top: 2 / 3, left: 0, width: 1, height: 1 / 3 }
    ])
    expect(rects(2, LANDSCAPE_PHONE, 'auto').map((rect) => rect.width)).toEqual([0.5, 0.5])
    expect(rects(3, LANDSCAPE_PHONE, 'auto').map((rect) => rect.height)).toEqual([
      1 / 3,
      1 / 3,
      1 / 3
    ])
  })

  it('stacks side by side in a portrait tablet, as the window shape always did', () => {
    expect(rects(2, IPAD_PORTRAIT, 'auto').map((rect) => rect.width)).toEqual([1, 1])
    expect(rects(2, IPAD_PORTRAIT, 'side-by-side').map((rect) => rect.width)).toEqual([0.5, 0.5])
    expect(rects(3, IPAD_LANDSCAPE, 'stacked').map((rect) => rect.height)).toEqual([
      1 / 3,
      1 / 3,
      1 / 3
    ])
  })

  it('leaves no hole when a pane closes and one survives', () => {
    const handles = resolveTerminalPaneHandles('a', ['a', 'b', 'c'], ['a', 'c'], true)
    expect(handles).toEqual(['a', 'c'])
    expect(rects(handles.length, IPAD_LANDSCAPE, 'auto')).toEqual([
      { top: 0, left: 0, width: 0.5, height: 1 },
      { top: 0, left: 0.5, width: 0.5, height: 1 }
    ])
  })

  it('shows only the active pane on a phone, and every open pane on a tablet', () => {
    const available = ['a', 'b', 'c', 'd']
    expect(resolveTerminalPaneHandles('b', ['a', 'b'], available, false)).toEqual(['a', 'b'])
    expect(resolveTerminalPaneHandles('b', ['a', 'b'], available, true)).toEqual(available)
    expect(resolveTerminalPaneHandles('b', null, available, true)).toEqual(['b'])
  })
})
