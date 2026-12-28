// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LARGE_MARKDOWN_PREVIEW_MAX_BYTES } from '../document-worker/markdown-preview-document-types'
import { MarkdownPreviewSizeGate } from './MarkdownPreviewSizeGate'
import { EditorMarkdownFileSurface } from '../../panel/EditorMarkdownFileSurface'

afterEach(cleanup)

const OVERSIZED_CONTENT = 'a'.repeat(LARGE_MARKDOWN_PREVIEW_MAX_BYTES + 1)

describe('MarkdownPreviewSizeGate', () => {
  it('renders children when content is within the preview size limit', () => {
    render(
      <MarkdownPreviewSizeGate content="# Hello" isInlinePreview>
        <div>preview body</div>
      </MarkdownPreviewSizeGate>
    )

    expect(screen.getByText('preview body')).toBeTruthy()
  })

  it('tells separate-preview callers to open the file to view its source', () => {
    render(
      <MarkdownPreviewSizeGate content={OVERSIZED_CONTENT}>
        <div>preview body</div>
      </MarkdownPreviewSizeGate>
    )

    expect(screen.queryByText('preview body')).toBeNull()
    expect(
      screen.getByText(
        'File is larger than the 8.00 MB preview limit. Open the file to view its source.'
      )
    ).toBeTruthy()
  })

  it('tells inline-preview callers to switch to Source to view this file', () => {
    render(
      <MarkdownPreviewSizeGate content={OVERSIZED_CONTENT} isInlinePreview>
        <div>preview body</div>
      </MarkdownPreviewSizeGate>
    )

    expect(screen.queryByText('preview body')).toBeNull()
    expect(
      screen.getByText(
        'File is larger than the 8.00 MB preview limit. Switch to Source to view this file.'
      )
    ).toBeTruthy()
  })

  it('tells diff callers to switch to source mode to view the diff', () => {
    render(
      <MarkdownPreviewSizeGate content={OVERSIZED_CONTENT} isDiff isInlinePreview>
        <div>preview body</div>
      </MarkdownPreviewSizeGate>
    )

    expect(screen.queryByText('preview body')).toBeNull()
    expect(
      screen.getByText(
        'File is larger than the 8.00 MB preview limit. Switch to source mode to view the diff.'
      )
    ).toBeTruthy()
  })

  it('passes inline preview mode from EditorMarkdownFileSurface when previewing an oversized file', () => {
    render(
      <EditorMarkdownFileSurface
        activeFile={{
          id: 'file-1',
          filePath: '/repo/README.md',
          relativePath: 'README.md',
          worktreeId: 'repo::/repo',
          language: 'markdown',
          mode: 'edit',
          isDirty: false
        }}
        viewStateScopeId="tab-1"
        editorViewStateKey="tab-1"
        currentContent={OVERSIZED_CONTENT}
        mdViewMode="preview"
        inlineMarkdownRenderState={{ renderMode: 'preview', richModeUnsupportedMessage: null }}
        showMarkdownTableOfContents={false}
        showMarkdownFrontmatter={false}
        onCloseMarkdownTableOfContents={vi.fn()}
        markdownAnnotationsEnabled={false}
        markdownDocuments={{
          markdownDocuments: [],
          openMarkdownDocument: vi.fn(),
          onOpenDocLink: vi.fn(),
          previewProps: { markdownDocuments: [], onOpenDocument: vi.fn() },
          mdSave: async () => true
        }}
        getMarkdownSourceLineOffset={() => 0}
        handleContentChange={vi.fn()}
        handleDirtyStateHint={vi.fn()}
        monacoEditor={<div>monaco</div>}
      />
    )

    expect(
      screen.getByText(
        'File is larger than the 8.00 MB preview limit. Switch to Source to view this file.'
      )
    ).toBeTruthy()
  })
})
