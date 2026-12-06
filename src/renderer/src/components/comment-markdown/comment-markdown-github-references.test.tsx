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
