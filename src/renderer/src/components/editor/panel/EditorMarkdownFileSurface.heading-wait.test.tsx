// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

const TEXT = 'Intro\n\n## Budget\n\nmoney'
const file: OpenFile = {
  id: 'file-1',
  filePath: '/repo/plan.md',
  relativePath: 'plan.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  isDirty: false,
  mode: 'edit'
}
const loaded: FileContent = { content: TEXT, isBinary: false }
let setContent: (content: FileContent | undefined) => void
const finishReload = (): void => setContent(loaded)

function ReloadingPlan(): React.JSX.Element {
  const [content, setFileContent] = useState<FileContent | undefined>({ ...loaded, isStale: true })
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
      reloadContent={() => setFileContent(undefined)}
    />
  )
}

async function openPlanAtBudget(
  source: 'chat' | 'editor' = 'chat',
  shown: 'old text' | 'unread' = 'old text'
): Promise<Editor> {
  render(<ReloadingPlan />)
  const editor = await findEditor()
  await settle()
  if (shown === 'unread') {
    act(() => setContent(undefined))
  }
  act(() =>
    useAppStore.setState({
      pendingMarkdownAnchor: {
        fileId: 'file-1',
        anchor: 'budget',
        ...(source === 'chat' ? { fromChat: true } : {})
      }
    })
  )
  return editor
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

beforeEach(() => {
  vi.stubGlobal('api', anyApi())
  HTMLElement.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ pendingMarkdownAnchor: null })
  vi.unstubAllGlobals()
})

it('keeps typing where the user started while a reload holds the heading back', async () => {
  const editor = await openPlanAtBudget()
  act(() => void editor.commands.focus(1))
  await type(editor, 'A')
  await type(editor, 'B')
  act(finishReload)
  await type(editor, 'C')

  expect(editor.getText({ blockSeparator: '|' })).toBe('ABCIntro|Budget|money')
})

it('leaves the caret where the user clicked while a reload holds the heading back', async () => {
  const editor = await openPlanAtBudget()
  act(() => {
    editor.view.dom.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    editor.commands.focus(1)
  })
  act(finishReload)
  await settle()
  await type(editor, 'A')

  expect(editor.getText({ blockSeparator: '|' })).toBe('AIntro|Budget|money')
})

it.each([
  { source: 'chat', retry: 'automatic', expected: 'Intro|ABudget|money' },
  { source: 'chat', retry: 'clicked', expected: 'AIntro|Budget|money' },
  { source: 'editor', retry: 'clicked', expected: 'Intro|ABudget|money' }
] as const)(
  '$source link, $retry retry after a failed read',
  async ({ source, retry, expected }) => {
    await openPlanAtBudget(source, 'unread')
    act(() => setContent({ content: '', isBinary: false, loadError: 'access denied' }))
    if (retry === 'clicked') {
      const button = screen.getByRole('button', { name: 'Retry' })
      fireEvent.pointerDown(button)
      fireEvent.click(button)
    } else {
      act(() => setContent(undefined))
    }
    act(finishReload)
    const editor = await findEditor()
    await settle()
    await type(editor, 'A')

    expect(editor.getText({ blockSeparator: '|' })).toBe(expected)
  }
)

it.each([
  { source: 'chat', input: 'click', expected: 'AIntro|Budget|money' },
  { source: 'chat', input: 'Shift', expected: 'Intro|ABudget|money' },
  { source: 'editor', input: 'click', expected: 'Intro|ABudget|money' }
] as const)('$source link, $input during the first read', async ({ source, input, expected }) => {
  await openPlanAtBudget(source, 'unread')
  const loading = screen.getByText('Loading...')
  if (input === 'click') {
    fireEvent.pointerDown(loading)
  } else {
    fireEvent.keyDown(loading, { key: input })
  }
  act(finishReload)
  const editor = await findEditor()
  await settle()
  await type(editor, 'A')

  expect(editor.getText({ blockSeparator: '|' })).toBe(expected)
})

it('goes to the heading at once for a link inside the editor, even during a reload', async () => {
  const editor = await openPlanAtBudget('editor')
  await settle()
  fireEvent.pointerDown(document.body)
  act(finishReload)
  await settle()
  await type(editor, 'A')

  expect(editor.getText({ blockSeparator: '|' })).toBe('Intro|ABudget|money')
})
