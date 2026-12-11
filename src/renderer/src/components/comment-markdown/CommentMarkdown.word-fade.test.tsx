// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { memo, type ComponentProps } from 'react'

import CommentMarkdown, { type CommentMarkdownExtension } from './CommentMarkdown'

afterEach(cleanup)

type MarkdownNode = { type: string; data?: { hName?: string }; children?: MarkdownNode[] }

function emphasisAsSpan(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    if (child.type === 'emphasis') {
      child.data = { hName: 'span' }
    }
    emphasisAsSpan(child)
  }
}

const markedSpans: CommentMarkdownExtension = {
  remarkPlugins: [() => emphasisAsSpan],
  sanitizeAttributes: {},
  components: {
    span: memo(function Marked({ children }: ComponentProps<'span'>) {
      return <mark>{children}</mark>
    })
  }
}

describe('word fade', () => {
  it("keeps an extension's own spans while words fade and after", () => {
    const content = 'Read *the note* now'
    const view = render(<CommentMarkdown content={content} extension={markedSpans} />)
    expect(view.container.querySelector('mark')?.textContent).toBe('the note')
    view.rerender(
      <CommentMarkdown content={content} extension={markedSpans} growing fadeFrom={0} />
    )
    expect(view.container.querySelector('mark')?.textContent).toBe('the note')
    expect(view.container.querySelectorAll('[data-word]').length).toBeGreaterThan(0)
    view.rerender(<CommentMarkdown content={content} extension={markedSpans} />)
    expect(view.container.querySelector('mark')?.textContent).toBe('the note')
  })

  it('fades words in text that a plugin split off', () => {
    const view = render(
      <CommentMarkdown
        content="Fixed in #12 then more words"
        githubRepo={{ owner: 'acme', repo: 'app' }}
        growing
        fadeFrom={9}
      />
    )
    const words = Array.from(
      view.container.querySelectorAll('[data-word]'),
      (word) => word.textContent
    )
    expect(words).toEqual(['then', 'more', 'words'])
  })

  it('keeps only a held selection of earlier words as elements, and the rest plain', () => {
    const content = 'First paragraph words.\n\nSecond paragraph words.\n\nThird new words'
    const view = render(
      <CommentMarkdown
        content={content}
        growing
        fadeFrom={content.indexOf('new')}
        fadeHold={{ from: 6, to: 22 }}
      />
    )
    const words = Array.from(
      view.container.querySelectorAll('[data-word]'),
      (word) => word.textContent
    )
    expect(words).toEqual(['paragraph', 'words.', 'new', 'words'])
  })
})
