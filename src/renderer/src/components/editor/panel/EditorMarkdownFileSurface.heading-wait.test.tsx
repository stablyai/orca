// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { EditorMarkdownFileSurface } from './EditorMarkdownFileSurface'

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
let finishReload: () => void

function ReloadingPlan(): React.JSX.Element {
  const [isStale, setIsStale] = useState(true)
  const [isDirty, setIsDirty] = useState(false)
  finishReload = () => setIsStale(false)
  return (
    <EditorMarkdownFileSurface
      activeFile={{ ...file, isDirty }}
      viewStateScopeId="file-1"
      editorViewStateKey="file-1"
      currentContent={TEXT}
      isContentStale={isStale}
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
      monacoEditor={<div />}
    />
  )
}

async function openPlanAtBudget(): Promise<Editor> {
  render(<ReloadingPlan />)
  const dom = await waitFor(
    () => {
      const found = document.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')
      expect(found?.editor).toBeDefined()
      return found
    },
    { timeout: 10_000 }
  )
  await settle()
  act(() => useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'budget' } }))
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
