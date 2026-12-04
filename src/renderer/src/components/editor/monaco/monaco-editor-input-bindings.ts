import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { editor } from 'monaco-editor'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { getMonacoCodebaseSearchQuery } from './monaco-codebase-search'
import { formatSelectionReference } from '../contextual-copy/selection-copy'
import { openAddToChatMenuAt } from '../../native-chat/selection-quotes/add-to-chat-point-menu'
import { formatNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { getDiffCommentPopoverLeft } from '../../diff-comments/diff-comment-popover-position'
import {
  installEditorAddReviewNoteShortcut,
  installEditorSaveShortcut,
  installMonacoEditorFindShortcut
} from '../commands/editor-shortcuts'
import {
  getMonacoMarkdownSelectionAnnotationTarget,
  type MonacoMarkdownSelectionAnnotationTarget
} from '../markdown-source-tools/monaco/monaco-markdown-selection-annotation'
import { handleMonacoLargeTextPaste, MONACO_PASTE_MAX_BYTES } from './monaco-large-text-paste'
import { emitWakaTimeEditorSignal } from '@/runtime/wakatime/wakatime-editor-signal'
import type { MarkdownCommentPopoverState } from '../markdown-source-tools/monaco/use-monaco-markdown-annotations'
import type { MonacoEditorPropsRef } from './monaco-editor-mount-params'

type MonacoEditorInputBindingsParams = {
  editorInstance: editor.IStandaloneCodeEditor
  worktreeId: string | undefined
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
    const value = editorInstance.getValue()
    propsRef.current.onSave(value)
  })
  const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
  const cleanupAddReviewNoteShortcut = installEditorAddReviewNoteShortcut(editorDomNode, () => {
    // Preserve open drafts during same-tick chords before the composer guard mounts.
    if (commentPopoverRef.current) {
      return true
    }
    if (!shouldShowMarkdownAnnotationsRef.current) {
      return false
    }
    // Read the live selection because the rendered annotation target lags by one render.
    const target = getMonacoMarkdownSelectionAnnotationTarget(
      editorInstance,
      editorInstance.getSelection(),
      getDiffCommentPopoverLeft(editorInstance, editorContainerRef.current) ?? undefined
    )
    if (!target) {
      return false
    }
    commentPopoverRef.current = target
    setCommentPopover(target)
    setSelectionAnnotationTarget(null)
    return true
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

  const emitEditorActivity = (kind: 'edit' | 'cursor' | 'read' | 'focus'): void => {
    const model = editorInstance.getModel()
    if (!model) {
      return
    }
    const filePath = model.uri.fsPath || model.uri.path
    if (!filePath) {
      return
    }
    const position = editorInstance.getPosition()
    emitWakaTimeEditorSignal({
      filePath,
      worktreeId,
      lineNumber: position?.lineNumber,
      cursorPos: position?.column,
      linesInFile: model.getLineCount(),
      language: model.getLanguageId(),
      kind
    })
  }
  const wakatimeContentSub = editorInstance.onDidChangeModelContent(() => {
    emitEditorActivity('edit')
  })
  const wakatimeCursorSub = editorInstance.onDidChangeCursorPosition(() => {
    emitEditorActivity('cursor')
  })
  const wakatimeSelectionSub = editorInstance.onDidChangeCursorSelection((event) => {
    if (!event.selection.isEmpty()) {
      emitEditorActivity('read')
    }
  })
  const wakatimeFocusSub = editorInstance.onDidFocusEditorText(() => {
    emitEditorActivity('focus')
  })
  const wakatimeScrollSub = editorInstance.onDidScrollChange((event) => {
    if (event.scrollTopChanged) {
      emitEditorActivity('read')
    }
  })

  return {
    disposeInputBindings: () => {
      cleanupSaveShortcut()
      cleanupFindShortcut()
      cleanupAddReviewNoteShortcut()
      pasteCaptureNode.removeEventListener('paste', onLargeTextPaste, { capture: true })
      searchInFilesAction.dispose()
      addToChatAction.dispose()
      wakatimeContentSub.dispose()
      wakatimeCursorSub.dispose()
      wakatimeSelectionSub.dispose()
      wakatimeFocusSub.dispose()
      wakatimeScrollSub.dispose()
    }
  }
}
