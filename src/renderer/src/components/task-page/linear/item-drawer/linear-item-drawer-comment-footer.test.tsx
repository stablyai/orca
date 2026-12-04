// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
