// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { captureGitHubImageUpload } from '@/components/github/github-image-upload'
import { useAppStore } from '@/store/index'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { GitHubCommentResult, PRComment } from '#shared/github/comments/comment-types'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { PRCommentsList } from './comments-list'
import { useChecksPanelCommentMutations } from './use-checks-panel-comment-mutations'

vi.mock(import('@/components/github/github-image-upload'), () => ({
  captureGitHubImageUpload: vi.fn()
}))

beforeEach(() => useAppStore.setState({ addPRConversationComment: post }))
afterEach(cleanup)

const prRepo = { host: 'github.com', owner: 'acme', repo: 'widgets' }
const post = vi.fn<() => Promise<GitHubCommentResult>>()
const reviewKey = (prNumber: number) =>
  checksPanelAsyncResultKey('widgets', 'main', prNumber, prRepo, 'head')
let shownKey = ''

type CommentGroups = Parameters<typeof useChecksPanelCommentMutations>[0]
type FixtureFields<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { [Key in keyof T]?: FixtureFields<T[Key]> }
    : T

function panelGroups(value: FixtureFields<CommentGroups>): CommentGroups {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field posting a comment reads.
  return value as CommentGroups
}

function Panel({ prNumber, comments }: { prNumber: number; comments?: PRComment[] }) {
  shownKey = reviewKey(prNumber)
  const { handleAddPRComment } = useChecksPanelCommentMutations(
    panelGroups({
      workspace: {
        activeWorktree: null,
        branch: 'main',
        repo: { id: 'widgets', path: '/widgets' }
      },
      panel: { confirm: async () => true },
      commentsRead: { commentsRef: { current: [] }, setComments: () => {} },
      review: {
        pr: { number: prNumber, headSha: 'head', prRepo },
        prCacheKey: 'widgets',
        prNumber
      },
      activeRead: { isCurrentAsyncResult: (key) => key === shownKey },
      commentResolution: { commentsDisabledReason: undefined }
    })
  )
  return (
    <TooltipProvider>
      <PRCommentsList
        comments={comments ?? []}
        commentsLoading={false}
        loadingSkeleton={false}
        selectionContextKey={shownKey}
        imageUploadAddress={{
          runtime: { kind: 'local' },
          target: { kind: 'slug', owner: 'acme', repo: 'widgets' }
        }}
        onAddComment={handleAddPRComment}
        onReply={async () => ({ ok: true })}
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

it('posts indented code at the start of a comment as typed', async () => {
  post.mockResolvedValue({
    ok: true,
    comment: { id: 1, author: '', authorAvatarUrl: '', body: '', createdAt: '', url: '' }
  })
  render(<Panel prNumber={4} />)
  fireEvent.click(screen.getByRole('button', { name: /comment|conversation/i }))
  const typed = '    if user:\n        return'
  fireEvent.change(box()!, { target: { value: typed } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await act(async () => {})
  expect(post).toHaveBeenCalledWith('/widgets', 4, typed, expect.anything())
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

it('keeps a reply whose only content is an image still uploading', async () => {
  let finish: (url: string) => void = () => {}
  vi.mocked(captureGitHubImageUpload).mockReturnValue(
    () => new Promise((resolve) => (finish = resolve))
  )
  const comments = ['ann', 'bob'].map((author, index) => ({
    id: index + 1,
    author,
    authorAvatarUrl: '',
    body: 'Hello',
    createdAt: '2026-01-01T00:00:00Z',
    url: ''
  }))
  render(<Panel prNumber={11} comments={comments} />)
  const replyButtons = screen.getAllByRole('button', { name: 'Reply' })
  fireEvent.click(replyButtons[0])
  const uploadingBox = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Reply to/)
  const { placeholder } = uploadingBox
  const image = new File(['x'], 'shot.png', { type: 'image/png' })
  await act(async () => {
    fireEvent.paste(uploadingBox, {
      clipboardData: { files: [image], types: [], getData: () => '' }
    })
  })
  fireEvent.click(replyButtons[1])
  await act(async () => finish('https://example.com/shot.png'))
  expect(screen.getByPlaceholderText(placeholder)).toMatchObject({
    value: '![shot.png](<https://example.com/shot.png>)'
  })
})

it('moves an erased reply to the next comment, and keeps a written one', () => {
  const comments = ['ann', 'bob'].map((author, index) => ({
    id: index + 1,
    author,
    authorAvatarUrl: '',
    body: 'Hello',
    createdAt: '2026-01-01T00:00:00Z',
    url: ''
  }))
  const reply = (author: string) =>
    screen.queryByPlaceholderText<HTMLTextAreaElement>(`Reply to ${author}`)
  const start = (author: string) => {
    const group = screen
      .getAllByTestId('pr-comment-group')
      .find((element) => within(element).queryByText(author))
    fireEvent.click(within(group!).getAllByRole('button', { name: 'Reply' })[0])
  }
  render(<Panel prNumber={10} comments={comments} />)
  start('ann')
  fireEvent.change(reply('ann')!, { target: { value: 'Yes' } })
  fireEvent.change(reply('ann')!, { target: { value: '' } })
  start('bob')
  expect(reply('ann')).toBeNull()
  fireEvent.change(reply('bob')!, { target: { value: 'Agreed' } })
  start('ann')
  expect(reply('bob')).toMatchObject({ value: 'Agreed' })
})
