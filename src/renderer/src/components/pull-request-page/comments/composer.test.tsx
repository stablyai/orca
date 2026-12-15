// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { addIssueCommentForRepo } from '@/components/github/github-work-item-comment-mutations'
import { GHCommentComposer } from './composer'

vi.mock('@/components/github/github-work-item-comment-mutations', () => ({
  addIssueCommentForRepo: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))

afterEach(() => {
  cleanup()
  vi.mocked(addIssueCommentForRepo).mockReset()
  vi.mocked(toast.error).mockReset()
})

it('posts once when the send shortcut is pressed twice during a slow send', async () => {
  let finishSend: () => void = () => {}
  vi.mocked(addIssueCommentForRepo).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSend = () => resolve({ ok: false, error: 'slow send done' })
      })
  )
  render(
    <TooltipProvider>
      <GHCommentComposer
        repoPath="/repo"
        issueNumber={7}
        itemType="pr"
        mentionOptions={[]}
        onCommentAdded={vi.fn()}
      />
    </TooltipProvider>
  )
  const textarea = screen.getByPlaceholderText('Add a comment…')
  fireEvent.change(textarea, { target: { value: 'Looks good' } })

  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })
  expect(addIssueCommentForRepo).toHaveBeenCalledTimes(1)

  await act(async () => finishSend())
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })
  expect(addIssueCommentForRepo).toHaveBeenCalledTimes(2)
})

it('keeps edits typed while a send is in flight after it succeeds', async () => {
  let finishSend: () => void = () => {}
  vi.mocked(addIssueCommentForRepo).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSend = () =>
          resolve({
            ok: true,
            comment: {
              id: 1,
              author: 'octocat',
              authorAvatarUrl: '',
              body: 'Looks good',
              createdAt: '2026-01-01T00:00:00Z',
              url: ''
            }
          })
      })
  )
  render(
    <TooltipProvider>
      <GHCommentComposer
        repoPath="/repo"
        issueNumber={7}
        itemType="pr"
        mentionOptions={[]}
        onCommentAdded={vi.fn()}
      />
    </TooltipProvider>
  )
  const textarea = screen.getByPlaceholderText('Add a comment…')
  fireEvent.change(textarea, { target: { value: 'Looks good' } })
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })
  fireEvent.change(textarea, { target: { value: 'Follow-up question' } })

  await act(async () => finishSend())
  expect(textarea).toHaveProperty('value', 'Follow-up question')
})

it('shows the post reason without Electron’s invoke wrapper', async () => {
  vi.mocked(addIssueCommentForRepo).mockRejectedValue(
    new Error("Error invoking remote method 'gh:addIssueComment': Error: Bad credentials")
  )
  render(
    <TooltipProvider>
      <GHCommentComposer
        repoPath="/repo"
        issueNumber={7}
        itemType="pr"
        mentionOptions={[]}
        onCommentAdded={vi.fn()}
      />
    </TooltipProvider>
  )
  const textarea = screen.getByPlaceholderText('Add a comment…')
  fireEvent.change(textarea, { target: { value: 'Looks good' } })
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })

  expect(toast.error).toHaveBeenCalledWith('Bad credentials')
})
