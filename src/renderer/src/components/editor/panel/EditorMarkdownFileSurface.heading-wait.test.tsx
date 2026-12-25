// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FileContent } from '../loading/editor-panel-content-types'
import { EditorEditFileSurface } from './EditorEditFileSurface'

const anyApi = (): unknown =>
  new Proxy(() => () => {}, {
    get: (_target, key) => (key === 'then' ? undefined : anyApi()),
    apply: (_target, _this, args) =>
      typeof args[0] === 'function' ? () => {} : new Promise(() => {})
  })

const file: OpenFile = {
  id: 'file-1',
  filePath: '/repo/plan.md',
  relativePath: 'plan.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  isDirty: false,
  mode: 'edit'
}
let setContent: (content: FileContent) => void

function ReloadingPlan(): React.JSX.Element {
  const [content, setFileContent] = useState<FileContent>({
    content: 'Intro',
    isBinary: false,
    isStale: true
  })
  const [isDirty, setIsDirty] = useState(false)
  setContent = setFileContent
  return (
    <EditorEditFileSurface
      activeFile={{ ...file, isDirty }}
      viewStateScopeId="file-1"
      editorViewStateKey="file-1"
      diffViewStateKey="file-1"
      pdfViewStateKey="file-1"
      pdfPreferenceKey="file-1"
      fileContent={content}
      diffContent={undefined}
      editBuffer={undefined}
      activeConflictEntry={null}
      monacoLanguage="markdown"
      isMarkdown
      isMermaid={false}
      isCsv={false}
      isNotebook={false}
      isChangesMode={false}
      sideBySide={false}
      pendingEditorReveal={null}
      getConflictNavigation={() => undefined}
      mdViewMode="rich"
      inlineMarkdownRenderState={{ renderMode: 'rich-editor', richModeUnsupportedMessage: null }}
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
      handleDirtyStateHint={setIsDirty}
      handleSave={async () => true}
      reloadContent={() => {}}
    />
  )
}

async function findEditor(): Promise<Editor> {
  const dom = await waitFor(
    () => {
      const found = document.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')
      expect(found?.editor).toBeDefined()
      return found
    },
    { timeout: 10_000 }
  )
  return dom!.editor!
}

/** The heading's caret lands one frame after its jump. */
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })

const type = async (editor: Editor, text: string): Promise<void> => {
  await act(async () => editor.view.dispatch(editor.state.tr.insertText(text)))
  await settle()
}

const linkToBudget = (): void =>
  act(() =>
    useAppStore.setState({
      pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'budget', fromChat: true }
    })
  )

beforeEach(() => {
  vi.stubGlobal('api', anyApi())
  HTMLElement.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ pendingMarkdownAnchor: null })
  vi.unstubAllGlobals()
})

it('puts typing under a heading the reload brings, but never moves typing already under way', async () => {
  const reloaded = { content: 'Intro\n\n## Budget\n\nmoney', isBinary: false }
  render(<ReloadingPlan />)
  const editor = await findEditor()
  await settle()
  linkToBudget()
  await settle()
  act(() => setContent(reloaded))
  await settle()
  await type(editor, 'X')
  expect(editor.getText({ blockSeparator: '|' })).toBe('Intro|XBudget|money')

  cleanup()
  render(<ReloadingPlan />)
  const typedEditor = await findEditor()
  act(() => setContent({ ...reloaded, isStale: true }))
  await settle()
  linkToBudget()
  act(() => void typedEditor.commands.focus(1))
  await type(typedEditor, 'A')
  await type(typedEditor, 'B')
  act(() => setContent(reloaded))
  await type(typedEditor, 'C')
  expect(typedEditor.getText({ blockSeparator: '|' })).toBe('ABCIntro|Budget|money')
})
