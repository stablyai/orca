// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  MARKDOWN_RENDER_OVERRIDE_MAX_MATH_EXPRESSIONS,
  RICH_MARKDOWN_MAX_MATH_EXPRESSIONS
} from '../../../../../../shared/editor/markdown/rich-markdown-size-limit'
import { getEditorPanelRenderModel } from '../../panel/editor-panel-render-model'
import { EditorMarkdownFileSurface } from '../../panel/EditorMarkdownFileSurface'
import type { useMarkdownDocuments } from '../documents/useMarkdownDocuments'

vi.mock('@/store/actions', () => ({
  appStoreActions: {
    setMarkdownRichModeSizeOverride: vi.fn(),
    consumePendingMarkdownAnchor: vi.fn()
  }
}))

vi.mock('../navigation/usePendingMarkdownAnchor', () => ({
  usePendingMarkdownAnchor: () => null
}))

vi.mock('../../editor-lazy-views', () => ({
  MarkdownPreview: () => <div data-editor-view="preview" />,
  RichMarkdownEditor: () => <div data-editor-view="rich-editor" />
}))

const markdownFile: OpenFile = {
  id: '/repo/paper.md',
  filePath: '/repo/paper.md',
  relativePath: 'paper.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  mode: 'edit',
  isDirty: false
}

const markdownDocumentsStub: ReturnType<typeof useMarkdownDocuments> = {
  markdownDocuments: [],
  openMarkdownDocument: async () => {},
  onOpenDocLink: () => {},
  previewProps: { markdownDocuments: [], onOpenDocument: async () => {} },
  mdSave: async () => true
}

function makeMathDoc(count: number): string {
  return Array.from({ length: count }, (_, index) => `$a_${index}$`).join(' ')
}

function buildRenderModel(content: string, sizeOverridden = false) {
  return getEditorPanelRenderModel({
    activeFile: markdownFile,
    fileContents: { [markdownFile.id]: { content, isBinary: false } },
    editorDrafts: {},
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: { [markdownFile.id]: 'rich' },
    markdownRichModeSizeOverridden: sizeOverridden,
    isChangesMode: false,
    hasGitBaseline: true,
    canOpenWorkspaceFileBrowser: true
  })
}

afterEach(() => {
  cleanup()
})

describe('math-heavy markdown render guard', () => {
  it('falls back to source mode with an Open anyway button between the soft and hard math limits', () => {
    const content = makeMathDoc(RICH_MARKDOWN_MAX_MATH_EXPRESSIONS + 1)
    const model = buildRenderModel(content, false)
    expect(model.inlineMarkdownRenderState?.renderMode).toBe('source')

    render(
      <EditorMarkdownFileSurface
        activeFile={markdownFile}
        viewStateScopeId="pane-1"
        editorViewStateKey="paper"
        currentContent={content}
        mdViewMode="rich"
        inlineMarkdownRenderState={model.inlineMarkdownRenderState}
        showMarkdownTableOfContents={false}
        showMarkdownFrontmatter={false}
        onCloseMarkdownTableOfContents={vi.fn()}
        markdownAnnotationsEnabled={false}
        markdownDocuments={markdownDocumentsStub}
        getMarkdownSourceLineOffset={() => 0}
        handleContentChange={vi.fn()}
        handleDirtyStateHint={vi.fn()}
        monacoEditor={<div data-editor-view="source" />}
      />
    )

    expect(
      screen.getByText(
        `File has more than ${RICH_MARKDOWN_MAX_MATH_EXPRESSIONS} math formulas for rich editing. Showing source mode instead.`
      )
    ).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Open anyway' })).not.toBeNull()
    expect(buildRenderModel(content, true).inlineMarkdownRenderState?.renderMode).toBe(
      'rich-editor'
    )
  })

  it('blocks Open anyway past the hard math expression ceiling', () => {
    const content = makeMathDoc(MARKDOWN_RENDER_OVERRIDE_MAX_MATH_EXPRESSIONS + 1)
    const model = buildRenderModel(content, true)
    expect(model.inlineMarkdownRenderState?.renderMode).toBe('source')

    render(
      <EditorMarkdownFileSurface
        activeFile={markdownFile}
        viewStateScopeId="pane-1"
        editorViewStateKey="paper"
        currentContent={content}
        mdViewMode="rich"
        inlineMarkdownRenderState={model.inlineMarkdownRenderState}
        showMarkdownTableOfContents={false}
        showMarkdownFrontmatter={false}
        onCloseMarkdownTableOfContents={vi.fn()}
        markdownAnnotationsEnabled={false}
        markdownDocuments={markdownDocumentsStub}
        getMarkdownSourceLineOffset={() => 0}
        handleContentChange={vi.fn()}
        handleDirtyStateHint={vi.fn()}
        monacoEditor={<div data-editor-view="source" />}
      />
    )

    expect(screen.queryByRole('button', { name: 'Open anyway' })).toBeNull()
  })
})
