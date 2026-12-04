// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import { toast } from 'sonner'
import { CommentsList } from './Comments'

const api = vi.hoisted(() => ({ updateIssueCommentBySlug: vi.fn() }))

vi.mock('@/runtime/repository-github/github-slug-owner-api', () => ({
  gitHubSlugApiForTarget: () => api
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/components/comment-markdown/CommentMarkdown', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>
}))

const comment: PRComment = {
  id: 7,
  author: 'octocat',
  authorAvatarUrl: '',
  body: 'original text',
  createdAt: '2026-01-01T00:00:00Z',
  url: 'https://github.com/o/r/issues/1#issuecomment-7'
}

describe('CommentsList edit', () => {
  beforeEach(() => {
    api.updateIssueCommentBySlug.mockReset()
    vi.mocked(toast.error).mockClear()
  })

  afterEach(() => {
    cleanup()
  })

  it.each([
    [
      'returns an error',
      () =>
        api.updateIssueCommentBySlug.mockResolvedValue({
          ok: false,
          error: { type: 'network_error', message: 'offline' }
        })
    ],
    ['rejects', () => api.updateIssueCommentBySlug.mockRejectedValue(new Error('ipc closed'))]
  ])('keeps the edited text in the editor when the save %s', async (_label, arrangeSave) => {
    arrangeSave()
    const onChange = vi.fn()
    render(
      <CommentsList
        owner="o"
        repo="r"
        comments={[comment]}
        sourceTarget={{ kind: 'local' }}
        onChange={onChange}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(textarea, { target: { value: 'edited text' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    // Wait for the save to settle before checking the editor is still open.
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('edited text')
    expect(onChange).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })
})
