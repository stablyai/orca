// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { EditorEditFileSurface } from './EditorEditFileSurface'

afterEach(cleanup)

const props: ComponentProps<typeof EditorEditFileSurface> = {
  activeFile: {
    id: 'tab',
    filePath: '/srv/a.txt',
    relativePath: 'a.txt',
    worktreeId: 'repo::/srv',
    language: 'plaintext',
    mode: 'edit',
    isDirty: true
  },
  viewStateScopeId: 'tab',
  editorViewStateKey: 'tab',
  diffViewStateKey: 'tab',
  pdfViewStateKey: 'tab',
  pdfPreferenceKey: 'tab',
  fileContent: undefined,
  diffContent: undefined,
  editBuffer: 'typed before the restart',
  activeConflictEntry: null,
  monacoLanguage: 'plaintext',
  isMarkdown: false,
  isMermaid: false,
  isCsv: false,
  isNotebook: false,
  mdViewMode: 'source',
  inlineMarkdownRenderState: null,
  isChangesMode: false,
  sideBySide: false,
  showMarkdownTableOfContents: false,
  showMarkdownFrontmatter: false,
  onCloseMarkdownTableOfContents: vi.fn(),
  markdownAnnotationsEnabled: false,
  pendingEditorReveal: null,
  markdownDocuments: {
    markdownDocuments: [],
    openMarkdownDocument: vi.fn(),
    onOpenDocLink: vi.fn(),
    previewProps: { markdownDocuments: [], onOpenDocument: vi.fn() },
    mdSave: async () => true
  },
  getConflictNavigation: vi.fn(),
  getMarkdownSourceLineOffset: () => 0,
  handleContentChange: vi.fn(),
  handleDirtyStateHint: vi.fn(),
  handleSave: async () => true,
  reloadContent: vi.fn()
}

it.each([
  ['is being read', undefined],
  ['could not be read', { content: '', isBinary: false, loadError: 'offline' }]
])('shows the unsaved text of a file that %s', (_, fileContent) => {
  render(<EditorEditFileSurface {...props} fileContent={fileContent} />)
  expect(screen.getByText('typed before the restart')).toBeTruthy()
})
