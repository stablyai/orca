// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RICH_MARKDOWN_MAX_MATH_EXPRESSIONS } from '../../../../../../shared/editor/markdown/rich-markdown-size-limit'

const captured = vi.hoisted(() => ({
  largePreview: false,
  documentEnabled: false
}))

vi.mock('./use-markdown-preview-foundation', () => ({
  useMarkdownPreviewFoundation: ({ content }: { content: string }) => ({
    rootRef: { current: null },
    bodyRef: { current: null },
    renderedContent: content,
    isSearchOpen: false,
    canShowReviewTools: false,
    tableOfContentsItems: [],
    editorFontSize: 14,
    isDark: false,
    frontmatterVisible: true,
    commentOwner: null
  })
}))

vi.mock('../document-worker/use-markdown-preview-document', () => ({
  useMarkdownPreviewDocument: (content: string, enabled: boolean) => {
    captured.documentEnabled = enabled
    return { content, status: 'loading' as const, refreshing: false, refreshFailure: null }
  }
}))

vi.mock('../search/use-markdown-preview-document-search', () => ({
  useMarkdownPreviewDocumentSearch: () => ({})
}))

vi.mock('../viewport/use-markdown-preview-viewport', () => ({
  useMarkdownPreviewViewport: () => ({
    navigateToTableOfContentsItem: vi.fn(),
    setRootRef: vi.fn()
  })
}))

vi.mock('../review/use-markdown-preview-review-actions', () => ({
  useMarkdownPreviewReviewActions: () => ({})
}))

vi.mock('../review/use-markdown-preview-annotation-renderers', () => ({
  useMarkdownPreviewAnnotationRenderers: () => ({})
}))

vi.mock('../render-tree/use-markdown-preview-components', () => ({
  useMarkdownPreviewComponents: () => ({
    components: {},
    previewImageContext: {}
  })
}))

vi.mock('./MarkdownPreviewSurface', () => ({
  MarkdownPreviewSurface: ({ largePreview }: { largePreview: boolean }) => {
    captured.largePreview = largePreview
    return <div data-large-preview={String(largePreview)} />
  }
}))

vi.mock('../../../native-chat/selection-quotes/SelectionAddToChatPopover', () => ({
  SelectionAddToChatPopover: () => null
}))

import MarkdownPreview from './MarkdownPreview'

afterEach(() => {
  cleanup()
  captured.largePreview = false
  captured.documentEnabled = false
})

describe('MarkdownPreview math-heavy virtualization routing', () => {
  it('routes a small-byte but math-dense document through the virtualized worker preview', () => {
    const mathDenseDoc = Array.from(
      { length: RICH_MARKDOWN_MAX_MATH_EXPRESSIONS + 1 },
      (_, index) => `$x_${index}$`
    ).join(' ')

    const { container } = render(
      <MarkdownPreview
        content={mathDenseDoc}
        filePath="/repo/paper.md"
        scrollCacheKey="paper:preview"
      />
    )

    expect(captured.largePreview).toBe(true)
    expect(captured.documentEnabled).toBe(true)
    expect(container.querySelector('[data-large-preview="true"]')).not.toBeNull()
  })

  it('keeps ordinary math documents on the direct preview path', () => {
    const smallDoc = 'Inline math $a^2 + b^2 = c^2$ and $e^{i\\pi} + 1 = 0$.'

    const { container } = render(
      <MarkdownPreview content={smallDoc} filePath="/repo/note.md" scrollCacheKey="note:preview" />
    )

    expect(captured.largePreview).toBe(false)
    expect(captured.documentEnabled).toBe(false)
    expect(container.querySelector('[data-large-preview="false"]')).not.toBeNull()
  })
})
