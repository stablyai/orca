// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import CommentMarkdown from './CommentMarkdown'

afterEach(cleanup)

function referenceLinks(githubRepo: { owner: string; repo: string; host?: string }): string[] {
  const view = render(
    <CommentMarkdown
      variant="document"
      content="Fixes #12, see other/lib#3"
      githubRepo={githubRepo}
    />
  )
  return Array.from(view.container.querySelectorAll('a'), (a) => a.getAttribute('href') ?? '')
}

// A GitHub Enterprise project's `#12` pointed at github.com: a 404 or another public repo.
it('links references in a GitHub Enterprise project to its own host', () => {
  expect(referenceLinks({ owner: 'acme', repo: 'app', host: 'ghe.example.com' })).toEqual([
    'https://ghe.example.com/acme/app/issues/12',
    'https://ghe.example.com/other/lib/issues/3'
  ])
})

it('links references in a github.com project to github.com', () => {
  expect(referenceLinks({ owner: 'acme', repo: 'app' })).toEqual([
    'https://github.com/acme/app/issues/12',
    'https://github.com/other/lib/issues/3'
  ])
})
