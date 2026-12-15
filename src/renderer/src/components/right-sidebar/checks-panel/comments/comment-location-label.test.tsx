// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import { CommentLocationLabel } from './comment-controls'

afterEach(cleanup)

function comment(overrides: Partial<PRComment>): PRComment {
  return {
    id: 1,
    author: 'reviewer',
    authorAvatarUrl: '',
    body: 'why remove this?',
    createdAt: '2026-12-01T00:00:00Z',
    url: 'https://github.com/o/r/pull/1#discussion_r1',
    path: 'src/app.ts',
    threadId: 'T1',
    ...overrides
  }
}

function renderLabel(c: PRComment) {
  const onOpenLocation = vi.fn()
  render(<CommentLocationLabel comment={c} className="loc" onOpenLocation={onOpenLocation} />)
  return onOpenLocation
}

describe('CommentLocationLabel', () => {
  it('does not open the working copy at an old-file line for a comment on a deleted line', () => {
    const onOpenLocation = renderLabel(comment({ side: 'LEFT', line: 120 }))
    fireEvent.click(screen.getByText('app.ts:L120'))
    expect(screen.queryByRole('button')).toBeNull()
    expect(onOpenLocation).not.toHaveBeenCalled()
  })

  it('still opens a new-file comment at the start of its range', () => {
    const onOpenLocation = renderLabel(comment({ side: 'RIGHT', line: 12, startLine: 10 }))
    fireEvent.click(screen.getByRole('button', { name: 'app.ts:L10-L12' }))
    expect(onOpenLocation).toHaveBeenCalledExactlyOnceWith('src/app.ts', 10)
  })

  it('opens a comment with no side at its line', () => {
    const onOpenLocation = renderLabel(comment({ line: 7 }))
    fireEvent.click(screen.getByRole('button', { name: 'app.ts:L7' }))
    expect(onOpenLocation).toHaveBeenCalledExactlyOnceWith('src/app.ts', 7)
  })

  it('keeps a file comment with no line as a plain label', () => {
    const onOpenLocation = renderLabel(comment({ side: 'RIGHT' }))
    fireEvent.click(screen.getByText('app.ts'))
    expect(screen.queryByRole('button')).toBeNull()
    expect(onOpenLocation).not.toHaveBeenCalled()
  })
})
