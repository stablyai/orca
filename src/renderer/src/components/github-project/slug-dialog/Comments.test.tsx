// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import { toast } from 'sonner'
import { CommentsList, NewCommentForm } from './Comments'

const api = vi.hoisted(() => ({
  updateIssueCommentBySlug: vi.fn(),
  deleteIssueCommentBySlug: vi.fn(),
  addIssueCommentBySlug: vi.fn()
}))

vi.mock('@/runtime/repository-github/github-slug-owner-api', () => ({
  gitHubSlugApiForTarget: () => api
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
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
  url: 'https://github.com/o/r/issues/1#issuecomment-7'
}

describe('CommentsList edit', () => {
  beforeEach(() => {
    api.updateIssueCommentBySlug.mockReset()
    vi.mocked(toast.error).mockClear()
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
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit comment' })
    fireEvent.change(textarea, { target: { value: 'edited text' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    // Wait for the save to settle before checking the editor is still open.
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('edited text')
    expect(onChange).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })
})

function commentWith(id: number): PRComment {
  return {
    ...comment,
    id,
    body: `comment ${id}`,
    url: `https://github.com/o/r/issues/1#issuecomment-${id}`
  }
}

function CommentsHarness({ initial }: { initial: PRComment[] }): React.JSX.Element {
  const [comments, setComments] = useState(initial)
  return (
    <>
      <CommentsList
        owner="o"
        repo="r"
        comments={comments}
        sourceTarget={{ kind: 'local' }}
        onChange={setComments}
      />
      <NewCommentForm
        owner="o"
        repo="r"
        number={1}
        sourceTarget={{ kind: 'local' }}
        onAdded={(added) => setComments((current) => [...current, added])}
      />
    </>
  )
}

function pendingDeletes(): PromiseWithResolvers<{ ok: true }>[] {
  const pending: PromiseWithResolvers<{ ok: true }>[] = []
  api.deleteIssueCommentBySlug.mockImplementation(() => {
    const deferred = Promise.withResolvers<{ ok: true }>()
    pending.push(deferred)
    return deferred.promise
  })
  return pending
}

function clickDelete(index: number): void {
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[index])
}

describe('CommentsList hidden comments', () => {
  it('folds a comment hidden on GitHub and leaves the others open', () => {
    const hidden: PRComment = {
      ...commentWith(1),
      body: 'hidden text',
      isResolved: true
    }
    render(
      <CommentsList
        owner="o"
        repo="r"
        comments={[hidden, commentWith(2)]}
        sourceTarget={{ kind: 'local' }}
        onChange={vi.fn()}
      />
    )

    expect(screen.getByText('comment 2')).toBeTruthy()
    expect(screen.queryByText('hidden text')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /octocat/ }))
    expect(screen.getByText('hidden text')).toBeTruthy()
  })
})

describe('CommentsList overlapping changes', () => {
  beforeEach(() => {
    api.deleteIssueCommentBySlug.mockReset()
    api.addIssueCommentBySlug.mockReset()
  })

  it('keeps both comments deleted when two deletes overlap', async () => {
    const pending = pendingDeletes()
    render(<CommentsHarness initial={[commentWith(1), commentWith(2), commentWith(3)]} />)

    clickDelete(0)
    clickDelete(1)
    expect(pending).toHaveLength(2)

    await act(async () => pending[0].resolve({ ok: true }))
    await act(async () => pending[1].resolve({ ok: true }))

    expect(screen.queryByText('comment 1')).toBeNull()
    expect(screen.queryByText('comment 2')).toBeNull()
    expect(screen.getByText('comment 3')).toBeTruthy()
  })

  it('keeps a comment added while a delete is pending', async () => {
    const pending = pendingDeletes()
    api.addIssueCommentBySlug.mockResolvedValue({ ok: true, comment: commentWith(4) })
    render(<CommentsHarness initial={[commentWith(1), commentWith(2)]} />)

    clickDelete(0)
    fireEvent.change(screen.getByRole('textbox', { name: 'Write a comment…' }), {
      target: { value: 'comment 4' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    await screen.findByText('comment 4')

    await act(async () => pending[0].resolve({ ok: true }))

    expect(screen.queryByText('comment 1')).toBeNull()
    expect(screen.getByText('comment 2')).toBeTruthy()
    expect(screen.getByText('comment 4')).toBeTruthy()
  })
})
