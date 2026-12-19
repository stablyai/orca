import { describe, expect, it } from 'vitest'
import type { Element } from 'hast'
import { orderedListWideNumberIndent } from './markdown-ordered-list-indent'

const li = (value?: string): Element => ({
  type: 'element',
  tagName: 'li',
  properties: value === undefined ? {} : { value },
  children: []
})

const ol = (items: Element[], start?: number): Element => ({
  type: 'element',
  tagName: 'ol',
  properties: start === undefined ? {} : { start },
  children: items.flatMap((item) => [{ type: 'text', value: '\n' }, item])
})

describe('orderedListWideNumberIndent', () => {
  it('keeps the list classes alone while every number fits two digits', () => {
    expect(orderedListWideNumberIndent(ol([li(), li()]))).toBeUndefined()
    expect(orderedListWideNumberIndent(ol([li(), li()], 98))).toBeUndefined()
  })

  it('widens by one ch per digit past two, counting from start', () => {
    expect(orderedListWideNumberIndent(ol([li(), li(), li(), li(), li()], 100))).toBe('1ch')
    // 99 items from 2 end at 100.
    expect(
      orderedListWideNumberIndent(
        ol(
          Array.from({ length: 99 }, () => li()),
          2
        )
      )
    ).toBe('1ch')
    expect(orderedListWideNumberIndent(ol([li(), li(), li()], 9998))).toBe('3ch')
  })

  it('reads typed item numbers and continues counting after them', () => {
    expect(orderedListWideNumberIndent(ol([li('1'), li('2'), li('1000')]))).toBe('2ch')
    expect(orderedListWideNumberIndent(ol([li('99'), li()]))).toBe('1ch')
  })
})
