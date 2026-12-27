// @vitest-environment happy-dom
// Data loss: a reload landed before the rich view handed its typing to the store, and the view
// replaced its document with the disk text.
import { renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { stampCleanTabDiskBaseline } from '@/components/editor/external-changes/editor-clean-tab-disk-baseline'
import { createRichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { useRichMarkdownPendingSerialization } from '@/components/editor/rich-markdown/document/useRichMarkdownPendingSerialization'
import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown/schema/rich-markdown-extensions'
import { useRichMarkdownProgrammaticSync } from '@/components/editor/rich-markdown/instance/useRichMarkdownProgrammaticSync'

const FILE_ID = '/repo/note.md'
const ON_DISK = 'The original line.\n'
const AGENT_WROTE = 'The original line.\n\nA line from the agent.\n'
const ref = <T>(current: T) => ({ current })

it('keeps typing the view has not committed when a reload lands first', () => {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: ON_DISK,
    contentType: 'markdown'
  })
  // Stable refs: a ref that changes between renders makes the pending hook flush on rerender.
  const textRefs = {
    lastCommittedMarkdownRef: ref(ON_DISK),
    originalSourceRef: ref(ON_DISK),
    baseCanonicalRef: ref(ON_DISK),
    onContentChangeRef: ref((markdown: string) =>
      useAppStore.getState().setEditorDraft(FILE_ID, markdown)
    )
  }
  const pendingRefs = {
    editorRef: ref<Editor | null>(editor),
    reconcileRoundTripRef: ref((): string | null => null)
  }
  const syncRefs = {
    isApplyingProgrammaticUpdateRef: ref(false),
    rootRef: ref<HTMLDivElement | null>(null)
  }
  const setMenu = (): void => {}
  useAppStore.setState({
    openFiles: [
      {
        id: FILE_ID,
        filePath: FILE_ID,
        relativePath: 'note.md',
        worktreeId: 'wt-1',
        language: 'markdown',
        mode: 'edit',
        isDirty: false,
        lastKnownDiskSignature: getDiskBaselineSignature(ON_DISK)
      }
    ]
  })
  const view = renderHook(
    ({ content }: { content: string }) => {
      const pending = useRichMarkdownPendingSerialization({
        fileId: FILE_ID,
        ...textRefs,
        ...pendingRefs
      })
      useRichMarkdownProgrammaticSync({
        ...textRefs,
        ...syncRefs,
        codec,
        content,
        docLinkMenuSetter: setMenu,
        editor,
        fileId: FILE_ID,
        filePath: FILE_ID,
        flushPendingSerialization: pending.flushPendingSerialization,
        runtimeTarget: null,
        serializeTimerRef: pending.serializeTimerRef,
        pendingEditGenerationRef: pending.pendingEditGenerationRef,
        slashMenuSetter: setMenu,
        worktreeId: 'wt-1',
        worktreeRoot: null
      })
      return pending
    },
    { initialProps: { content: ON_DISK } }
  )

  // A keystroke, as the editor's onUpdate handles it: dirty at once, the text committed 300 ms later.
  editor.view.dispatch(
    editor.state.tr.insertText(' Typed by the user.', editor.state.doc.firstChild!.nodeSize - 1)
  )
  useAppStore.getState().markFileDirty(FILE_ID, true)
  const pending = view.result.current
  pending.serializeTimerRef.current = window.setTimeout(pending.flushPendingSerialization, 300)
  // The agent's text lands before that: the loader publishes the disk text and stamps the dirty
  // tab, and the view's effect runs after both.
  stampCleanTabDiskBaseline(FILE_ID, { content: AGENT_WROTE, isBinary: false })
  view.rerender({ content: AGENT_WROTE })

  expect(editor.getText()).toBe('The original line. Typed by the user.')
  expect(useAppStore.getState().editorDrafts[FILE_ID]).toBe(
    'The original line. Typed by the user.\n'
  )
  // Another view's newer text still wins over typing this view has not committed.
  editor.view.dispatch(
    editor.state.tr.insertText(' More.', editor.state.doc.firstChild!.nodeSize - 1)
  )
  pending.serializeTimerRef.current = window.setTimeout(pending.flushPendingSerialization, 300)
  useAppStore.getState().setEditorDraft(FILE_ID, 'Text from the other view.\n')
  view.rerender({ content: 'Text from the other view.\n' })

  expect(editor.getText()).toBe('Text from the other view.')
  expect(useAppStore.getState().editorDrafts[FILE_ID]).toBe('Text from the other view.\n')
  view.unmount()
  editor.destroy()
})
