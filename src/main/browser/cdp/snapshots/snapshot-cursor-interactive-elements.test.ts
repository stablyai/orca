import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { CURSOR_INTERACTIVE_ELEMENTS_EXPRESSION } from './snapshot-cursor-interactive-elements'

function scan(textContent: string): { text: string; tag: string }[] {
  const element = {
    tagName: 'DIV',
    ariaLabel: undefined,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
    textContent
  }
  const sandbox = {
    document: {
      querySelectorAll: (selector: string) => (selector.startsWith('[onclick]') ? [element] : [])
    },
    window: { getComputedStyle: () => ({ cursor: 'auto' }) }
  }
  return JSON.parse(runInNewContext(CURSOR_INTERACTIVE_ELEMENTS_EXPRESSION, sandbox))
}

describe('cursor interactive element names', () => {
  it('does not cut a long label in the middle of a surrogate pair', () => {
    const [item] = scan(`${'a'.repeat(79)}😀 is a button`)
    expect(item?.text).toBe('a'.repeat(79))
  })

  it('keeps 80 code units when the cut does not split a surrogate pair', () => {
    expect(scan('a'.repeat(100))[0]?.text).toBe('a'.repeat(80))
  })
})
