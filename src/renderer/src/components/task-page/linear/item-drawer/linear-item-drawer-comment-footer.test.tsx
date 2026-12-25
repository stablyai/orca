// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { linearAddIssueComment } from '@/runtime/linear/runtime-linear-issue-client'
import { LinearIssueCommentFooter } from './linear-item-drawer-comment-footer'

vi.mock('@/runtime/linear/runtime-linear-issue-client', () => ({
  linearAddIssueComment: vi.fn()
}))
vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))

afterEach(() => {
  cleanup()
  vi.mocked(linearAddIssueComment).mockReset()
})

it('posts once when the send shortcut is pressed twice during a slow send', async () => {
  let finishSend: () => void = () => {}
  vi.mocked(linearAddIssueComment).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSend = () => resolve({ ok: false, error: 'slow send done' })
      })
  )
  render(<LinearIssueCommentFooter issueId="issue-1" onCommentAdded={vi.fn()} />)
  const textarea = screen.getByPlaceholderText('Add a comment…')
  fireEvent.change(textarea, { target: { value: 'Looks good' } })

  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })
  expect(linearAddIssueComment).toHaveBeenCalledTimes(1)

  await act(async () => finishSend())
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })
  expect(linearAddIssueComment).toHaveBeenCalledTimes(2)
})

it('keeps edits typed while a send is in flight after it succeeds', async () => {
  let finishSend: () => void = () => {}
  vi.mocked(linearAddIssueComment).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSend = () => resolve({ ok: true, id: 'comment-1' })
      })
  )
  render(<LinearIssueCommentFooter issueId="issue-1" onCommentAdded={vi.fn()} />)
  const textarea = screen.getByPlaceholderText('Add a comment…')
  fireEvent.change(textarea, { target: { value: 'Looks good' } })
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
  })
  fireEvent.change(textarea, { target: { value: 'Follow-up question' } })

  await act(async () => finishSend())
  expect(textarea).toHaveProperty('value', 'Follow-up question')
})

it('reports a comment refused after the issue was left and keeps its text for that issue', async () => {
  const showError = vi.spyOn(toast, 'error')
  let refuse: () => void = () => {}
  vi.mocked(linearAddIssueComment).mockImplementation(
    () =>
      new Promise((resolve) => {
        refuse = () => resolve({ ok: false, error: 'No permission' })
      })
  )
  const openIssue = (issueId: string) => {
    const { unmount } = render(
      <LinearIssueCommentFooter issueId={issueId} onCommentAdded={vi.fn()} />
    )
    return { unmount, box: screen.getByPlaceholderText<HTMLTextAreaElement>('Add a comment…') }
  }
  const first = openIssue('issue-left')
  fireEvent.change(first.box, { target: { value: 'Long answer' } })
  await act(async () => {
    fireEvent.keyDown(first.box, { key: 'Enter', metaKey: true })
  })
  first.unmount()

  const whileSending = openIssue('issue-left')
  expect(whileSending.box.value).toBe('')
  whileSending.unmount()
  await act(async () => refuse())

  expect(showError).toHaveBeenCalledWith('Failed to add comment', { description: 'No permission' })
  expect(openIssue('issue-left').box.value).toBe('Long answer')
  cleanup()
  expect(openIssue('another-issue').box.value).toBe('')
})

it('does not offer a posted comment again when an edit was undone during the send', async () => {
  let finishSend: () => void = () => {}
  vi.mocked(linearAddIssueComment).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSend = () => resolve({ ok: true, id: 'comment-1' })
      })
  )
  const openIssue = () =>
    render(<LinearIssueCommentFooter issueId="issue-edit-undone" onCommentAdded={vi.fn()} />)
  const box = () => screen.getByPlaceholderText<HTMLTextAreaElement>('Add a comment…')
  const first = openIssue()
  fireEvent.change(box(), { target: { value: 'Posted' } })
  await act(async () => {
    fireEvent.keyDown(box(), { key: 'Enter', metaKey: true })
  })
  fireEvent.change(box(), { target: { value: 'Posted ' } })
  fireEvent.change(box(), { target: { value: 'Posted' } })
  await act(async () => finishSend())
  first.unmount()

  openIssue()
  expect(box().value).toBe('')
})
