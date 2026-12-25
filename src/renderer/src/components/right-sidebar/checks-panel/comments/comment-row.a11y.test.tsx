// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import { CommentRow } from './comment-row'
import { getPRCommentPresentationClasses } from './pr-comment-presentation'

vi.mock('@/components/comment-markdown/CommentMarkdown', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>
}))

afterEach(cleanup)

const comment: PRComment = {
  id: 7,
  author: 'octocat',
  authorAvatarUrl: '',
  body: 'original text',
  createdAt: '2026-01-01T00:00:00Z',
  url: 'https://github.com/o/r/pull/1#issuecomment-7'
}

it('names the inline comment edit textarea for screen readers', async () => {
  render(
    <CommentRow
      reviewKey="review"
      comment={comment}
      botAuthorOverrides={new Set()}
      isReply={false}
      showResolve={false}
      actionState="open"
      isQueued={false}
      presentation={getPRCommentPresentationClasses('flat')}
      now={Date.parse('2026-01-01T00:00:00Z')}
      onEditComment={async () => true}
    />
  )
  const trigger = screen.getByRole('button', { name: 'More comment actions' })
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
  })
  await act(async () => {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))
  })
  expect(screen.getByRole('textbox', { name: 'Edit comment' })).toBeTruthy()
})
