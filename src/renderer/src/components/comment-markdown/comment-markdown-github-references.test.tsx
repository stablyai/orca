// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import CommentMarkdown from './CommentMarkdown'

afterEach(cleanup)

const githubRepo = { owner: 'acme', repo: 'widgets' }

function linksIn(content: string, extra: Record<string, unknown> = {}): string[] {
  const view = render(
    <CommentMarkdown variant="document" content={content} githubRepo={githubRepo} {...extra} />
  )
  return Array.from(view.container.querySelectorAll('a'), (a) => a.textContent ?? '')
}

describe('GitHub reference links', () => {
  it('links a bare reference and keeps an escaped one as text', () => {
    expect(linksIn('row \\#1 here, plus #2')).toEqual(['#2'])
  })

  it('keeps escapes in a retained block while the next paragraph grows', () => {
    const paragraph = 'see \\#1 and #2\n\n'
    const reply = (tail: string) => (
      <CommentMarkdown
        variant="document"
        content={paragraph + tail}
        githubRepo={githubRepo}
        growing
      />
    )
    const view = render(reply('next'))
    view.rerender(reply('next paragraph'))
    expect(Array.from(view.container.querySelectorAll('a'), (a) => a.textContent)).toEqual(['#2'])
    expect(view.container.textContent).toContain('see #1 and #2')
  })

  it('keeps escapes aligned after GFM removes the task checkbox gap', () => {
    expect(linksIn('- [ ] \\#3 then #4')).toEqual(['#4'])
    expect(linksIn('- [ ] \\##1')).toEqual(['#1'])
  })

  it('decides escaping at the hash of a qualified reference', () => {
    expect(linksIn('acme/widgets\\#1 and acme/widgets#2')).toEqual(['acme/widgets#2'])
  })

  it('keeps the escape when a file-link pass rebuilds the text first', () => {
    // The file pass splits the paragraph's text into fresh nodes without positions before
    // the reference pass runs; the escape has to survive that rebuild.
    expect(
      linksIn('row \\#1 here, see src/main.ts, plus #2', {
        fileLinkExists: (link: { pathText: string }) => link.pathText === 'src/main.ts'
      })
    ).toEqual(['src/main.ts', '#2'])
  })
})
