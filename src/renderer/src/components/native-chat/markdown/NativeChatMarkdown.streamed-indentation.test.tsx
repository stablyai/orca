// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeChatMarkdown } from './NativeChatMarkdown'

afterEach(cleanup)

/** Each list item as its nesting depth and its own words. */
function listShape(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll('li'), (li) => {
    let depth = 0
    for (let up = li.parentElement; up && up !== root; up = up.parentElement) {
      if (up.tagName === 'LI') {
        depth++
      }
    }
    const own = Array.from(li.childNodes)
      .filter(
        (node) => !(node instanceof HTMLElement && (node.tagName === 'UL' || node.tagName === 'OL'))
      )
      .map((node) => node.textContent)
      .join('')
    return `${'  '.repeat(depth)}${own.trim()}`
  })
}

/** The reply as the chat draws it after streaming in; the row stays mounted when the turn ends. */
function streamedReply(reply: string): HTMLElement {
  const view = render(<NativeChatMarkdown content="" variant="document" streaming />)
  for (let at = 4; at < reply.length; at += 4) {
    view.rerender(<NativeChatMarkdown content={reply.slice(0, at)} variant="document" streaming />)
  }
  view.rerender(<NativeChatMarkdown content={reply} variant="document" />)
  return view.container
}

describe('a streamed reply with a block indented one to three spaces', () => {
  it('keeps sibling bullets side by side', () => {
    // Sub-bullets two spaces in under "1." are one space short of nesting, so they form their own list.
    const reply = [
      'Here is the plan:',
      '',
      '1. **Parser**',
      '  - Handle CRLF line endings',
      '  - Keep trailing whitespace',
      '  - Report the failing offset',
      '2. **Renderer**',
      '  - Draw nested lists',
      '  - Wrap long lines',
      ''
    ].join('\n')
    expect(listShape(streamedReply(reply))).toEqual([
      'Parser',
      'Handle CRLF line endings',
      'Keep trailing whitespace',
      'Report the failing offset',
      'Renderer',
      'Draw nested lists',
      'Wrap long lines'
    ])
  })

  it('keeps the code of an indented fence under a step as written', () => {
    const reply = [
      'To set it up:',
      '',
      '1. Install the dependencies:',
      '  ```bash',
      '  pnpm install',
      '  ```',
      '2. Start the app.',
      ''
    ].join('\n')
    expect(streamedReply(reply).querySelector('pre code')?.textContent).toBe('pnpm install\n')
  })
})
