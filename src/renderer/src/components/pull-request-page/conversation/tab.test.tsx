// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { addIssueCommentForRepo } from '@/components/github/github-work-item-comment-mutations'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import { ConversationTab } from './tab'

vi.mock('@/components/github/github-work-item-comment-mutations', () => ({
  addIssueCommentForRepo: vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.mocked(addIssueCommentForRepo).mockReset()
})

const item: GitHubWorkItem = {
  id: 'issue-12',
  type: 'issue',
  number: 12,
  title: 'Sample issue',
  state: 'open',
  url: 'https://example.com/sample-org/sample-repo/issues/12',
  labels: [],
  updatedAt: '2026-01-05T09:00:00Z',
  author: 'sample-author',
  repoId: 'sample-repo'
}

function comment(id: number, author: string): PRComment {
  return {
    id,
    author,
    authorAvatarUrl: 'data:,',
    body: `Comment from ${author}`,
    createdAt: `2026-01-05T1${id}:00:00Z`,
    url: ''
  }
}

function renderWithHeldSend(): () => void {
  let finishSend: () => void = () => {}
  vi.mocked(addIssueCommentForRepo).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSend = () => resolve({ ok: true, comment: comment(3, 'sample-author') })
      })
  )
  render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <ConversationTab
          item={item}
          repoPath="/repo"
          repoId="sample-repo"
          body=""
          comments={[comment(1, 'ann'), comment(2, 'bob')]}
          files={[]}
          headSha={undefined}
          baseSha={undefined}
          loading={false}
          detailsLoaded
          checks={[]}
          participants={[]}
          projectOrigin={undefined}
          onMutated={vi.fn()}
          onChecksUpdated={vi.fn()}
          onBodyUpdated={vi.fn()}
          onCommentAdded={vi.fn()}
          onReviewersRequested={vi.fn()}
        />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  return () => finishSend()
}

it('keeps another open reply and its text when an earlier reply finishes', async () => {
  const finishSend = renderWithHeldSend()
  const [replyToAnn, replyToBob] = screen.getAllByRole('button', { name: 'Reply to comment' })

  fireEvent.click(replyToAnn)
  const annForm = screen.getByPlaceholderText('Reply to @ann')
  fireEvent.change(annForm, { target: { value: 'Thanks ann' } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
  })
  expect(addIssueCommentForRepo).toHaveBeenCalledTimes(1)

  fireEvent.click(replyToBob)
  fireEvent.change(screen.getByPlaceholderText('Reply to @bob'), {
    target: { value: 'Draft for bob' }
  })

  await act(async () => finishSend())
  expect(screen.getByPlaceholderText('Reply to @bob')).toHaveProperty('value', 'Draft for bob')
})

it('keeps text typed while its reply is sending', async () => {
  const finishSend = renderWithHeldSend()
  const [replyToAnn] = screen.getAllByRole('button', { name: 'Reply to comment' })

  fireEvent.click(replyToAnn)
  const annForm = screen.getByPlaceholderText('Reply to @ann')
  fireEvent.change(annForm, { target: { value: 'Thanks ann' } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
  })
  fireEvent.change(annForm, { target: { value: 'Thanks ann, one more thing' } })

  await act(async () => finishSend())
  expect(screen.getByPlaceholderText('Reply to @ann')).toHaveProperty(
    'value',
    'Thanks ann, one more thing'
  )
})
