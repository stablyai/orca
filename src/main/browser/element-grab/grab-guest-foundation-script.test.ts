import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { GRAB_GUEST_FOUNDATION_SCRIPT } from './grab-guest-foundation-script'

// The guest fragment is an unclosed IIFE head; close it and hand back what the test drives.
function runGuestFragment<T>(expression: string, globals: Record<string, unknown> = {}): T {
  return runInNewContext(
    `${GRAB_GUEST_FOUNDATION_SCRIPT}\n;return ${expression};\n})()`,
    globals
  ) as T
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

it('clips page text at the limit without stranding half of a surrogate pair', () => {
  const clampStr = runGuestFragment<(s: string, max: number) => string>('clampStr')
  const text = `${'a'.repeat(199)}\u{1F600}tail`
  expect(clampStr(text, 200)).toBe(`${'a'.repeat(199)} (truncated)`)
  expect(clampStr(text, 200)).not.toMatch(LONE_SURROGATE)
})

it('keeps a stray half pair out of the middle when a text node is cut between siblings', async () => {
  const { Window } = await import('happy-dom')
  const window = new Window()
  try {
    const document = window.document
    const element = document.createElement('div')
    element.append(`${'a'}${' '.repeat(218)}\u{1F600}`)
    element.append('b'.repeat(100))
    const getBoundedText = runGuestFragment<(el: unknown, max: number) => string>(
      'getBoundedText',
      {
        document,
        NodeFilter: window.NodeFilter,
        pickerFrameDom: { ownerDocument: () => document }
      }
    )
    const snippet = getBoundedText(element, 200)
    expect(snippet).toBe(`a ${'b'.repeat(100)}`)
  } finally {
    await window.happyDOM.close()
  }
})
