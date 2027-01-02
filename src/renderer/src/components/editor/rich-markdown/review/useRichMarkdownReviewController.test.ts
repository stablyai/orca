// @vitest-environment happy-dom
// Data loss: a review note being typed in the rich Markdown editor died with its editor (a look at another
// tab in the pane, Rich Editor to Source and back). The next editor of the same view now gets it (as #84751).
import { act, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { afterEach, expect, it, vi } from 'vitest'
import { NO_RESOURCE_EVIDENCE } from '@/lib/workspace/ownership/workspace-copy-owner'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { useRichMarkdownReviewController } from './useRichMarkdownReviewController'
import { useRichMarkdownReviewData } from './useRichMarkdownReviewData'
import { useRichMarkdownReviewEditorEffects } from './useRichMarkdownReviewEditorEffects'

const SENTENCE = 'Ship the parser before the renderer.'
const PLAN = `# Plan\n\n${SENTENCE}\n`
const PLAN_GROWN = `# Plan\n\nAdded above.\n\n${SENTENCE}\n`

/** One rich view of the file: a real editor and its review hooks, wired as RichMarkdownEditor wires them. */
function openView(viewKey: string, source: string) {
  const root = document.body.appendChild(document.createElement('div'))
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  const scrollContainerRef = { current: root }
  const { result, unmount } = renderHook(() => {
    const review = useRichMarkdownReviewController({
      addDiffComment: async () => null,
      allDiffComments: [],
      content: source,
      editorRef: { current: editor },
      filePath: '/repo/plan.md',
      markdownAnnotationsEnabled: true,
      markdownReviewContent: source,
      markdownSourceLineOffset: 0,
      rootRef: scrollContainerRef,
      scrollContainerRef,
      noteSource: NO_RESOURCE_EVIDENCE,
      viewKey,
      paneFileKey: viewKey,
      worktreeId: 'wt',
      worktreeRoot: '/repo'
    })
    useRichMarkdownReviewEditorEffects({
      canAnnotateRichMarkdown: review.canAnnotateRichMarkdown,
      content: source,
      editor,
      markdownComments: review.markdownComments,
      markdownSourceLineOffset: 0,
      reopenKeptAnnotation: review.reopenKeptAnnotation,
      scrollContainerRef,
      syncAnnotationTarget: review.syncAnnotationTarget
    })
    return review
  })
  const leave = (): void => {
    unmount()
    editor.destroy()
    root.remove()
  }
  return { editor, root, result, leave }
}

afterEach(() => void vi.restoreAllMocks())

it('gives a half-typed note to the next rich editor of its view, on its text, and to no other view', () => {
  // happy-dom has no layout; the add-note target needs a selection with a size.
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 40, 120, 16))
  const first = openView('pane-a:plan.md:rich', PLAN)
  const paragraph = first.root.querySelector('p')!
  const from = first.editor.view.posAtDOM(paragraph, 0)
  act(() => {
    first.editor.commands.setTextSelection({ from, to: from + SENTENCE.length })
    window.getSelection()!.selectAllChildren(paragraph)
  })
  act(() => void first.result.current.openAnnotationPopover())
  expect(first.result.current.annotationPopover).toMatchObject({ lineNumber: 3 })
  first.result.current.onAnnotationBodyChange?.('half typed')
  first.leave()

  const otherView = openView('pane-b:plan.md:rich', PLAN)
  expect(otherView.result.current.annotationPopover).toBeNull()
  otherView.leave()

  // The paragraph moved down two lines while the view was away; the note follows its text.
  const back = openView('pane-a:plan.md:rich', PLAN_GROWN)
  expect(back.result.current.annotationPopover).toMatchObject({
    lineNumber: 5,
    selectedText: SENTENCE
  })
  expect(back.result.current.annotationPopover?.body).toBe('half typed')
  back.leave()

  // Left open, the note goes with its view again; cancelled, it waits nowhere.
  const again = openView('pane-a:plan.md:rich', PLAN_GROWN)
  expect(again.result.current.annotationPopover?.body).toBe('half typed')
  act(() => again.result.current.setAnnotationPopover(null))
  again.leave()
  const afterCancel = openView('pane-a:plan.md:rich', PLAN_GROWN)
  expect(afterCancel.result.current.annotationPopover).toBeNull()
  afterCancel.leave()
})

it('keeps the notes on a file outside the workspace, from Code mode and from older versions', () => {
  const scratchPath = '/home/user/chat-scratch/plan.md'
  const noteSavedUnder = (filePath: string) => ({
    id: filePath,
    worktreeId: 'wt',
    filePath,
    source: 'markdown' as const,
    lineNumber: 3,
    body: 'Ship it.',
    createdAt: 0,
    side: 'modified' as const
  })
  const { result, unmount } = renderHook(() =>
    useRichMarkdownReviewData({
      allDiffComments: [
        scratchPath,
        'home/user/chat-scratch/plan.md',
        'home/user/chat-scratch/other.md'
      ].map(noteSavedUnder),
      filePath: scratchPath,
      markdownAnnotationFilePath: scratchPath,
      markdownAnnotationsEnabled: true,
      markdownReviewContent: PLAN,
      worktreeId: 'wt',
      worktreeRoot: null
    })
  )
  expect(result.current.sourceRelativePath).toBe('/home/user/chat-scratch/plan.md')
  expect(result.current.markdownComments.map((comment) => comment.id)).toEqual([
    '/home/user/chat-scratch/plan.md',
    'home/user/chat-scratch/plan.md'
  ])
  unmount()
})
