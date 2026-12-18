import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { editor } from 'monaco-editor'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { getModelText } from '../model-lifetime/buffer-text/monaco-model-file-text'
import { getMonacoCodebaseSearchQuery } from './monaco-codebase-search'
import { formatSelectionReference } from '../contextual-copy/selection-copy'
import { openAddToChatMenuAt } from '../../native-chat/selection-quotes/add-to-chat-point-menu'
import { formatNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { getDiffCommentPopoverLeft } from '../../diff-comments/diff-comment-popover-position'
import {
  installEditorAddReviewNoteShortcut,
  installEditorSaveShortcut,
  installMonacoEditorFindShortcut,
  installMonacoEditorHistoryBindings
} from '../commands/editor-shortcuts'
import { focusReviewNoteDraft } from '../commands/review-note-dictation'
import {
  getMonacoMarkdownSelectionAnnotationTarget,
  MONACO_REVIEW_NOTES_AVAILABLE,
  type MonacoMarkdownSelectionAnnotationTarget
} from '../markdown-source-tools/monaco/monaco-markdown-selection-annotation'
import { handleMonacoLargeTextPaste, MONACO_PASTE_MAX_BYTES } from './monaco-large-text-paste'
import type { MarkdownCommentPopoverState } from '../markdown-source-tools/monaco/use-monaco-markdown-annotations'
import type { MonacoEditorPropsRef } from './monaco-editor-mount-params'

type MonacoEditorInputBindingsParams = {
  editorInstance: editor.IStandaloneCodeEditor
  worktreeId: string | undefined
  passiveMirror?: boolean
  editorContainerRef: MutableRefObject<HTMLDivElement | null>
  propsRef: MonacoEditorPropsRef
  readOnlyRef: MutableRefObject<boolean>
  commentPopoverRef: MutableRefObject<MarkdownCommentPopoverState | null>
  shouldShowMarkdownAnnotationsRef: MutableRefObject<boolean>
  setCommentPopover: Dispatch<SetStateAction<MarkdownCommentPopoverState | null>>
  setSelectionAnnotationTarget: Dispatch<
    SetStateAction<MonacoMarkdownSelectionAnnotationTarget | null>
  >
}

// Share teardown so editor disposal preserves shortcut and paste cleanup order.
export function installMonacoEditorInputBindings(params: MonacoEditorInputBindingsParams): {
  disposeInputBindings: () => void
} {
  const {
    editorInstance,
    worktreeId,
    passiveMirror = false,
    editorContainerRef,
    propsRef,
    readOnlyRef,
    commentPopoverRef,
    shouldShowMarkdownAnnotationsRef,
    setCommentPopover,
    setSelectionAnnotationTarget
  } = params

  const editorDomNode = editorInstance.getContainerDomNode()
  const pasteCaptureNode = editorContainerRef.current ?? editorDomNode
  const cleanupSaveShortcut = installEditorSaveShortcut(editorDomNode, () => {
    const model = editorInstance.getModel()
    if (model) {
      propsRef.current.onSave(getModelText(model))
    }
  })
  const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
  const cleanupHistoryBindings = passiveMirror
    ? () => {}
    : installMonacoEditorHistoryBindings(editorInstance)
  const addReviewNote = (): boolean => {
    if (!shouldShowMarkdownAnnotationsRef.current) {
      return false
    }
    // Preserve open drafts during same-tick chords before the composer guard mounts.
    if (commentPopoverRef.current) {
      focusReviewNoteDraft(editorContainerRef.current)
      return true
    }
    // The shortcut uses the live selection or caret, independent of the plus button.
    const target = getMonacoMarkdownSelectionAnnotationTarget(
      editorInstance,
      editorInstance.getSelection(),
      getDiffCommentPopoverLeft(editorInstance, editorContainerRef.current) ?? undefined,
      true
    )
    if (!target) {
      return false
    }
    commentPopoverRef.current = target
    setCommentPopover(target)
    setSelectionAnnotationTarget(null)
    return true
  }
  const cleanupAddReviewNoteShortcut = installEditorAddReviewNoteShortcut(
    editorDomNode,
    addReviewNote
  )
  const addReviewNoteAction = editorInstance.addAction({
    id: 'orca.addReviewNote',
    label: translate(
      'auto.components.diff.comments.DiffCommentPopover.f6c449191e',
      'Add note for the AI'
    ),
    precondition: `editorHasSelection && ${MONACO_REVIEW_NOTES_AVAILABLE}`,
    contextMenuGroupId: '9_cutcopypaste',
    contextMenuOrder: 6,
    run: () => {
      addReviewNote()
    }
  })
  const searchInFilesAction = editorInstance.addAction({
    id: 'orca.searchInFiles',
    label: translate('auto.components.editor.MonacoEditor.fd68ae03b3', 'Search in Files'),
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 2,
    run: () => {
      if (!worktreeId) {
        return
      }
      const query = getMonacoCodebaseSearchQuery(
        editorInstance.getModel(),
        editorInstance.getSelection(),
        editorInstance.getPosition()
      )
      if (!query) {
        return
      }
      const state = useAppStore.getState()
      state.showRightSidebarSearch({ query })
    }
  })
  const addToChatAction = editorInstance.addAction({
    id: 'orca.addSelectionToChat',
    label: translate('components.native-chat.addSelectionToChat', 'Add to chat'),
    precondition: 'editorHasSelection',
    contextMenuGroupId: '9_cutcopypaste',
    contextMenuOrder: 5,
    run: () => {
      const model = editorInstance.getModel()
      // Every cursor's range, in document order, so a multi-cursor or column selection keeps them all.
      const selections = (editorInstance.getSelections() ?? [])
        .filter((selection) => !selection.isEmpty())
        .sort((a, b) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn)
      const last = selections.at(-1)
      if (!worktreeId || !model || !last) {
        return
      }
      const reference = selections
        .map((selection) =>
          formatSelectionReference({
            relativePath: propsRef.current.relativePath,
            language: propsRef.current.language,
            selection,
            selectedText: model.getValueInRange(selection)
          })
        )
        .join('\n\n')
      // The target list opens under the end of the last range, where the user's eye already is.
      const visible = editorInstance.getScrolledVisiblePosition(last.getEndPosition())
      const box = editorDomNode.getBoundingClientRect()
      openAddToChatMenuAt({
        worktreeId,
        quote: formatNativeChatQuote(reference),
        launchSource: 'native_chat',
        x: box.left + (visible?.left ?? 0),
        y: box.top + (visible ? visible.top + visible.height : 0)
      })
    }
  })
  const onLargeTextPaste = (event: ClipboardEvent): void => {
    if (!event.composedPath().includes(editorDomNode)) {
      return
    }
    // Why: chunking re-serializes the document per chunk via @monaco-editor/react's onChange, so only enforce the cap.
    handleMonacoLargeTextPaste(editorInstance, event, {
      readOnly: readOnlyRef.current,
      directMaxBytes: MONACO_PASTE_MAX_BYTES,
      onPasteResult: (result) => {
        if (result.status === 'rejected' && result.reason === 'too-large') {
          toast.error(
            translate(
              'auto.components.editor.MonacoEditor.largePasteTooLarge',
              'Paste is too large.'
            )
          )
        }
      }
    })
  }
  pasteCaptureNode.addEventListener('paste', onLargeTextPaste, { capture: true })

  return {
    disposeInputBindings: () => {
      cleanupSaveShortcut()
      cleanupFindShortcut()
      cleanupHistoryBindings()
      cleanupAddReviewNoteShortcut()
      addReviewNoteAction.dispose()
      pasteCaptureNode.removeEventListener('paste', onLargeTextPaste, { capture: true })
      searchInFilesAction.dispose()
      addToChatAction.dispose()
    }
  }
}
