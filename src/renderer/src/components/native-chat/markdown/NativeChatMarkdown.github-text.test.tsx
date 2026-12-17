// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { reviewCommentMediaMarkdown } from '@/components/right-sidebar/checks-panel/comments/review-comment-markdown'
import { NativeChatMarkdown } from './NativeChatMarkdown'

afterEach(cleanup)

function githubText(content: string): HTMLElement {
  return render(
    <NativeChatMarkdown
      content={content}
      variant="document"
      chatSyntax={false}
      extension={reviewCommentMediaMarkdown}
    />
  ).container
}

it('draws a carousel fence in GitHub text as code, so it cannot load remote images', () => {
  const view = githubText(['```carousel', '![shot](https://example.com/a.png)', '```'].join('\n'))
  expect(view.querySelector('[role="region"]')).toBeNull()
  expect(view.querySelector('img')).toBeNull()
  expect(view.querySelector('pre')?.textContent).toContain('![shot](https://example.com/a.png)')
})

it('reads tildes and HTML in GitHub text as GitHub does', () => {
  const view = githubText('~flaky~ fixed, press <u>Save</u>')
  expect(view.querySelector('del')?.textContent).toBe('flaky')
  expect(view.textContent).not.toContain('<u>')
})
