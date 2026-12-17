// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { reviewCommentMediaMarkdown } from '@/components/right-sidebar/checks-panel/comments/review-comment-markdown'
import { NativeChatMarkdown } from './NativeChatMarkdown'

afterEach(cleanup)

const CAROUSEL = ['```carousel', '![shot](https://example.com/a.png)', '```'].join('\n')

it('draws a carousel fence in GitHub text as code, so it cannot load remote images', () => {
  const view = render(
    <NativeChatMarkdown
      content={CAROUSEL}
      variant="document"
      chatSyntax={false}
      extension={reviewCommentMediaMarkdown}
    />
  )
  expect(view.container.querySelector('[role="region"]')).toBeNull()
  expect(view.container.querySelector('img')).toBeNull()
  expect(view.container.querySelector('pre')?.textContent).toContain(
    '![shot](https://example.com/a.png)'
  )
})
