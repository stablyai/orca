// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import type { MarkdownPreviewProps } from '../markdown-preview/render-tree/markdown-preview-types'
import type { RichMarkdownEditorProps } from '../rich-markdown/instance/rich-markdown-editor-props'
import { EditorMarkdownFileSurface } from './EditorMarkdownFileSurface'

const markdownPreview = vi.fn((_props: MarkdownPreviewProps) => null)
const richMarkdownEditor = vi.fn((_props: RichMarkdownEditorProps) => null)

vi.mock('../editor-lazy-views', () => ({
  MarkdownPreview: (props: MarkdownPreviewProps) => markdownPreview(props),
  RichMarkdownEditor: (props: RichMarkdownEditorProps) => richMarkdownEditor(props)
}))

const file: OpenFile = {
  id: 'file-1',
  filePath: '/repo/guide.md',
  relativePath: 'guide.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  isDirty: false,
  mode: 'edit'
}

function renderSurface(mode: 'source' | 'preview' | 'rich-editor'): void {
  const viewMode: MarkdownViewMode = mode === 'rich-editor' ? 'rich' : mode
  render(
    <Suspense fallback={null}>
      <EditorMarkdownFileSurface
        activeFile={file}
        viewStateScopeId="file-1"
        editorViewStateKey="file-1"
        currentContent={'# Intro\n\ntext\n\n## Install\n\nmore'}
        mdViewMode={viewMode}
        inlineMarkdownRenderState={{ renderMode: mode, richModeUnsupportedMessage: null }}
        showMarkdownTableOfContents={false}
        showMarkdownFrontmatter={false}
        onCloseMarkdownTableOfContents={() => {}}
        markdownAnnotationsEnabled={false}
        markdownDocuments={{
          markdownDocuments: [],
          openMarkdownDocument: async () => {},
          onOpenDocLink: () => {},
          previewProps: { markdownDocuments: [], onOpenDocument: async () => {} },
          mdSave: async () => true
        }}
        getMarkdownSourceLineOffset={() => 0}
        handleContentChange={() => {}}
        handleDirtyStateHint={() => {}}
        monacoEditor={<div />}
      />
    </Suspense>
  )
}

describe('EditorMarkdownFileSurface pending heading anchor', () => {
  afterEach(() => {
    cleanup()
    markdownPreview.mockClear()
    richMarkdownEditor.mockClear()
    useAppStore.setState({ pendingMarkdownAnchor: null })
  })

  it('drops the anchor in source mode, where Monaco cannot reveal a heading', async () => {
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'install' } })
    renderSurface('source')
    await act(async () => {})

    expect(useAppStore.getState().pendingMarkdownAnchor).toBeNull()
  })

  it('hands the anchor to preview and consumes it once preview settles', async () => {
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'install' } })
    renderSurface('preview')
    await act(async () => {})

    const props = markdownPreview.mock.lastCall?.[0]
    expect(props?.initialAnchor).toBe('install')
    expect(useAppStore.getState().pendingMarkdownAnchor).not.toBeNull()

    act(() => props?.onInitialAnchorSettled?.())
    expect(useAppStore.getState().pendingMarkdownAnchor).toBeNull()
  })

  it('hands the anchor to the rich editor and consumes it once the editor settles', async () => {
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'install' } })
    renderSurface('rich-editor')
    await act(async () => {})

    const props = richMarkdownEditor.mock.lastCall?.[0]
    expect(props?.pendingAnchor).toEqual({ fileId: 'file-1', anchor: 'install' })
    expect(useAppStore.getState().pendingMarkdownAnchor).not.toBeNull()

    act(() => props?.onPendingAnchorSettled?.())
    expect(useAppStore.getState().pendingMarkdownAnchor).toBeNull()
  })

  it('leaves an anchor armed for another file', async () => {
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-2', anchor: 'install' } })
    renderSurface('source')
    await act(async () => {})

    expect(useAppStore.getState().pendingMarkdownAnchor).not.toBeNull()
  })
})
