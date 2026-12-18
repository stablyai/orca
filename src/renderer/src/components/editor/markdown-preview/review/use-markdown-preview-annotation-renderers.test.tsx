// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import { useMarkdownPreviewAnnotationRenderers } from './use-markdown-preview-annotation-renderers'
import type { MarkdownPreviewReviewActions } from './use-markdown-preview-review-actions'

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  cleanup()
})

function selectText(node: Node, start: number, end: number): void {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

const TEST_COMMENT_OWNER = {
  kind: 'folder',
  worktreeId: 'wt-1',
  executionHostId: 'local',
  runtimeEnvironmentId: 'local'
} as const

function PreviewBlockHarness({
  content = 'First sentence. Second sentence. Third sentence.',
  annotationQuote,
  initialActiveBlockKey = null,
  initialSelection = null,
  addDiffComment = vi.fn(async () => ({ id: 'note-1' }))
}: {
  content?: string
  annotationQuote?: string
  initialActiveBlockKey?: string | null
  initialSelection?: { blockKey: string; selectedText: string } | null
  addDiffComment?: ReturnType<typeof vi.fn>
}): React.JSX.Element {
  const [activeAnnotationBlockKey, setActiveAnnotationBlockKey] = useState<string | null>(
    initialActiveBlockKey
  )
  const [annotationSelection, setAnnotationSelection] = useState<{
    blockKey: string
    selectedText: string
  } | null>(initialSelection)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies only the foundation fields read by useMarkdownPreviewAnnotationRenderers.
  const foundation = {
    commentOwner: TEST_COMMENT_OWNER,
    sourceWorktree: { id: 'wt-1' },
    sourceRelativePath: 'notes.md',
    activeAnnotationBlockKey,
    setActiveAnnotationBlockKey,
    annotationSelection,
    setAnnotationSelection,
    activeReviewCommentId: null,
    attentionReviewCommentId: null,
    addDiffComment,
    clearDeliveredDiffComments: vi.fn(),
    copiedReviewNoteId: null,
    deleteDiffComment: vi.fn(),
    renderedContent: content,
    updateDiffComment: vi.fn()
  } as unknown as MarkdownPreviewFoundation

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies only the review action fields read by useMarkdownPreviewAnnotationRenderers.
  const reviewActions = {
    getMarkdownCommentsForRange: () => [],
    handleAnnotatedMarkdownBlockClick: vi.fn(),
    handleCopyMarkdownReviewNote: vi.fn()
  } as unknown as MarkdownPreviewReviewActions

  const { renderAnnotationControls } = useMarkdownPreviewAnnotationRenderers({
    foundation,
    reviewActions,
    filePath: '/repo/notes.md',
    content,
    markdownAnnotationsEnabled: true
  })

  return (
    <div data-annotation-block-key="p:1-1">
      <p>{content}</p>
      {renderAnnotationControls({ startLine: 1, endLine: 1 }, 'p:1-1', annotationQuote)}
    </div>
  )
}

describe('useMarkdownPreviewAnnotationRenderers composer quote', () => {
  it('shows the selected passage when opened from the + button and submits it', async () => {
    const addDiffComment = vi.fn(async () => ({ id: 'note-1' }))
    const { container } = render(<PreviewBlockHarness addDiffComment={addDiffComment} />)
    const textNode = container.querySelector('p')!.firstChild!
    selectText(textNode, 16, 32)

    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))

    expect(screen.getByText('Selected text')).not.toBeNull()
    expect(container.querySelector('.topo-diff-comment-quote-text')?.textContent).toBe(
      'Second sentence.'
    )

    fireEvent.change(screen.getByPlaceholderText('Add note for the AI'), {
      target: { value: 'Tighten phrasing' }
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add note' })[1]!)

    await waitFor(() => {
      expect(addDiffComment).toHaveBeenCalledWith(
        TEST_COMMENT_OWNER,
        expect.objectContaining({
          selectedText: 'Second sentence.',
          body: 'Tighten phrasing'
        })
      )
    })
  })

  it('falls back to the block quote when opened without a text selection', () => {
    const { container } = render(
      <PreviewBlockHarness content="Short block fallback." annotationQuote={undefined} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))

    expect(container.querySelector('.topo-diff-comment-quote-text')?.textContent).toBe(
      'Short block fallback.'
    )
  })

  it('shows a preselected passage and falls back to the block quote after reopening without selection', () => {
    const longSelection = 'Alpha beta gamma delta epsilon\nzeta eta theta iota kappa lambda mu'
    const { container } = render(
      <PreviewBlockHarness
        initialActiveBlockKey="p:1-1"
        initialSelection={{ blockKey: 'p:1-1', selectedText: longSelection }}
        annotationQuote="Whole block quote"
      />
    )

    expect(container.querySelector('.topo-diff-comment-quote-text')?.textContent).toBe(
      'Alpha beta gamma delta epsilon zeta eta theta iota kappa...'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(container.querySelector('.markdown-annotation-composer')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))
    expect(container.querySelector('.topo-diff-comment-quote-text')?.textContent).toBe(
      'Whole block quote'
    )
  })
})
