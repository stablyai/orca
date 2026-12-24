// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitLabEmojiMarkdown } from './gitlab-emoji-shortcodes'

afterEach(cleanup)

function alerts(content: string, gitlab = true): string[] {
  const { container } = render(
    <CommentMarkdown
      content={content}
      variant="document"
      extension={gitlab ? gitLabEmojiMarkdown : undefined}
    />
  )
  return [...container.querySelectorAll('[role="note"]')].map((note) =>
    [note.getAttribute('data-callout'), ...[...note.children].map((part) => part.textContent)]
      .join('|')
      .replace(/\s+/g, ' ')
  )
}

// Bodies from public gitlab.com issues; GitLab shows the rest of the marker line as the title.
it('shows the title GitLab alerts carry on their marker line', () => {
  expect(alerts('> [!caution] Bug uncovered\n>\n> First we must fix the bug.')).toEqual([
    'caution|Bug uncovered|First we must fix the bug.'
  ])
  expect(alerts('> [!warning] Data deletion\n> The data is gone for good.')).toEqual([
    'warning|Data deletion|The data is gone for good.'
  ])
  expect(alerts('> [!CAUTION] Merge only after `main` is green.')).toEqual([
    'caution|Merge only after main is green.'
  ])
  expect(alerts('> [!note]\n> Plain alerts keep their own label.')).toEqual([
    'note|Note|Plain alerts keep their own label.'
  ])
})

it('keeps GitHub reading a titled marker as a quote', () => {
  expect(alerts('> [!warning] Data deletion\n> The data is gone for good.', false)).toEqual([])
})
