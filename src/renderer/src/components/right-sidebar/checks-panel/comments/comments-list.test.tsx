// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { GitHubCommentResult } from '../../../../../../shared/github/comments/comment-types'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { PRCommentsList } from './comments-list'
import { useChecksPanelCommentMutations } from './use-checks-panel-comment-mutations'

afterEach(cleanup)

const prRepo = { host: 'github.com', owner: 'acme', repo: 'widgets' }
const post = vi.fn<() => Promise<GitHubCommentResult>>()
const reviewKey = (prNumber: number) =>
  checksPanelAsyncResultKey('widgets', 'main', prNumber, prRepo, 'head')
let shownKey = ''

function Panel({ prNumber }: { prNumber: number }) {
  shownKey = reviewKey(prNumber)
  const { handleAddPRComment } = useChecksPanelCommentMutations({
    activeWorktree: null,
    addPRConversationComment: post,
    addPRReviewCommentReply: post,
    branch: 'main',
    commentsDisabledReason: undefined,
    commentsRef: { current: [] },
    confirm: async () => true,
    isCurrentAsyncResult: (key) => key === shownKey,
    pr: {
      number: prNumber,
      title: 'Widgets',
      state: 'open',
      url: '',
      checksStatus: 'success',
      updatedAt: '',
      mergeable: 'MERGEABLE',
      headSha: 'head',
      prRepo
    },
    prCacheKey: 'widgets',
    prNumber,
    repo: { id: 'widgets', path: '/widgets', displayName: '', badgeColor: '', addedAt: 0 },
    setComments: () => {},
    setPRCommentReaction: async () => true
  })
  return (
    <TooltipProvider>
      <PRCommentsList
        comments={[]}
        commentsLoading={false}
        loadingSkeleton={false}
        selectionContextKey={shownKey}
        onAddComment={handleAddPRComment}
      />
    </TooltipProvider>
  )
}

const box = () => screen.queryByPlaceholderText<HTMLTextAreaElement>('Start conversation...')

it('returns a comment refused after its pull request was left there only', async () => {
  let answer: (result: GitHubCommentResult) => void = () => {}
  post.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  const { rerender } = render(<Panel prNumber={7} />)
  fireEvent.click(screen.getByRole('button', { name: /comment|conversation/i }))
  fireEvent.change(box()!, { target: { value: 'Long answer' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))

  rerender(<Panel prNumber={8} />)
  expect(box()).toBeNull()
  rerender(<Panel prNumber={7} />)
  expect(box()).toMatchObject({ value: 'Long answer', disabled: true })
  rerender(<Panel prNumber={8} />)
  await act(async () => answer({ ok: false, error: 'No permission' }))
  expect(box()).toBeNull()

  rerender(<Panel prNumber={7} />)
  expect(box()).toMatchObject({ value: 'Long answer', disabled: false })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  rerender(<Panel prNumber={8} />)
  await act(async () =>
    answer({
      ok: true,
      comment: { id: 1, author: '', authorAvatarUrl: '', body: '', createdAt: '', url: '' }
    })
  )
  rerender(<Panel prNumber={7} />)
  expect(box()).toBeNull()
  expect(post).toHaveBeenCalledTimes(2)
})

it('closes a box left with its text erased, but not while it is open', () => {
  const { rerender } = render(<Panel prNumber={9} />)
  fireEvent.click(screen.getByRole('button', { name: /comment|conversation/i }))
  fireEvent.change(box()!, { target: { value: 'Half a thought' } })
  rerender(<Panel prNumber={8} />)
  rerender(<Panel prNumber={9} />)
  fireEvent.change(box()!, { target: { value: '' } })
  expect(box()).toMatchObject({ value: '' })

  rerender(<Panel prNumber={8} />)
  rerender(<Panel prNumber={9} />)
  expect(box()).toBeNull()
})
