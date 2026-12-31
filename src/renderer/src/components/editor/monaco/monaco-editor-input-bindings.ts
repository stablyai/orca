import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { editor } from 'monaco-editor'
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
import { IKeybindingService } from 'monaco-editor/esm/vs/platform/keybinding/common/keybinding.js'
import { KEYBINDING_DEFINITIONS } from '#shared/keybindings/definitions'
import { isFunctionKeyToken } from '#shared/keybindings/parser'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '#shared/keybindings/text-input-shortcut-policy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { getModelText } from '@/lib/editor/monaco/monaco-model-file-text'
import { getMonacoCodebaseSearchQuery } from './monaco-codebase-search'
import { formatSelectionReference } from '../contextual-copy/selection-copy'
import { openAddToChatMenuAt } from '../../native-chat/selection-quotes/add-to-chat-point-menu'
import { formatNativeChatQuote } from '#shared/native-chat/input/quotes/native-chat-quote-selection'
import { getDiffCommentPopoverLeft } from '../../diff-comments/diff-comment-popover-position'
import {
  installEditorAddReviewNoteShortcut,
  installEditorSaveShortcut,
  installMonacoEditorFindShortcut,
  installMonacoEditorHistoryBindings
} from '../commands/editor-shortcuts'
import {
  getMonacoMarkdownSelectionAnnotationTarget,
  type MonacoMarkdownSelectionAnnotationTarget
} from '../markdown-source-tools/monaco/monaco-markdown-selection-annotation'
import {
  handleMonacoLargeTextPaste,
  MONACO_PASTE_MAX_BYTES
} from '@/lib/editor/monaco/monaco-large-text-paste'
import type { MarkdownCommentPopoverState } from '../markdown-source-tools/monaco/use-monaco-markdown-annotations'
import type { MonacoEditorPropsRef } from './monaco-editor-mount-params'

type MonacoEditorInputBindingsParams = {
  editorInstance: editor.IStandaloneCodeEditor
  worktreeId: string | undefined
  autoFocusOwnerRef?: RefObject<boolean>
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

const EDITOR_COMMANDS = KEYBINDING_DEFINITIONS.flatMap(({ id, fileEditorCommand }) =>
  fileEditorCommand ? [[id, fileEditorCommand] as const] : []
)

function installEditorCommandShortcuts(
  editorInstance: editor.IStandaloneCodeEditor,
  owner: RefObject<boolean>
) {
  // Ask Monaco which command would run here: F12 also navigates peek results and completes chords.
  const resolver = StandaloneServices.get(IKeybindingService)
  const onBodyKeyDown = editorInstance.onKeyDown((key) => {
    const event = key.browserEvent
    if (
      event.keyCode === 229 ||
      (!event.ctrlKey && !event.metaKey && !event.altKey && !isFunctionKeyToken(event.key)) ||
      textInputOwnsComposition(event) ||
      !owner.current ||
      !editorInstance.hasTextFocus() ||
      key.target !== key.target.ownerDocument.activeElement ||
      !resolver?.softDispatch ||
      resolver.inChordMode
    ) {
      return
    }

    const bindings = useAppStore.getState().keybindings
    if (!EDITOR_COMMANDS.some(([id]) => bindings[id] !== undefined)) {
      return
    }
    const platform = getShortcutPlatform()
    const native = resolver.softDispatch(key, key.target).commandId
    const displaced = EDITOR_COMMANDS.some(
      ([id, command]) => bindings[id] !== undefined && command === native
    )
    // A window handler can prevent the default without stopping Monaco's bubbling listener.
    if (event.defaultPrevented) {
      if (displaced) {
        key.stopPropagation()
      }
      return
    }
    const shortcut = EDITOR_COMMANDS.find(
      ([id]) => bindings[id] !== undefined && keybindingMatchesAction(id, event, platform, bindings)
    )
    // Leave retained defaults (and their context-sensitive alternatives) to Monaco.
    if (
      shortcut &&
      (shortcut[1] === native || keybindingMatchesAction(shortcut[0], event, platform))
    ) {
      return
    }

    const producesText = shortcutProducesText(event, platform)
    if (!displaced && (!shortcut || producesText)) {
      return
    }
    key.stopPropagation()
    if (producesText) {
      return
    }
    key.preventDefault()
    if (shortcut && !event.repeat) {
      editorInstance.trigger('keyboard', shortcut[1], undefined)
    }
  })

  // Find and rename inputs bypass onKeyDown, but Monaco still handles Find on container bubble.
  const container = editorInstance.getContainerDomNode()
  const onWidgetKeyDown = (event: KeyboardEvent): void => {
    if (
      !event.defaultPrevented ||
      !owner.current ||
      editorInstance.hasTextFocus() ||
      event.keyCode === 229 ||
      textInputOwnsComposition(event) ||
      resolver?.inChordMode
    ) {
      return
    }
    const bindings = useAppStore.getState().keybindings
    const platform = getShortcutPlatform()
    for (const id of ['editor.findNext', 'editor.findPrevious'] as const) {
      if (
        bindings[id] !== undefined &&
        keybindingMatchesAction(id, event, platform) &&
        !keybindingMatchesAction(id, event, platform, bindings)
      ) {
        event.stopPropagation()
        return
      }
    }
  }
  container.addEventListener('keydown', onWidgetKeyDown, true)
  return () => {
    container.removeEventListener('keydown', onWidgetKeyDown, true)
    onBodyKeyDown.dispose()
  }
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
  const cleanupCommandShortcuts =
    passiveMirror || !params.autoFocusOwnerRef
      ? undefined
      : installEditorCommandShortcuts(editorInstance, params.autoFocusOwnerRef)
  const cleanupHistoryBindings = passiveMirror
    ? () => {}
    : installMonacoEditorHistoryBindings(editorInstance)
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
    label: translate('components.native-chat.addSelectionToChat', 'Add to Chat'),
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
      const { relativePath, language } = propsRef.current
      const picked = selections.map((selection) => ({
        language,
        selection,
        selectedText: model.getValueInRange(selection)
      }))
      const quoteAs = (path: string): string =>
        formatNativeChatQuote(
          picked
            .map((part) => formatSelectionReference({ ...part, relativePath: path }))
            .join('\n\n')
        )
      // The target list opens under the end of the last range, where the user's eye already is.
      const visible = editorInstance.getScrolledVisiblePosition(last.getEndPosition())
      const box = editorDomNode.getBoundingClientRect()
      openAddToChatMenuAt({
        worktreeId,
        quote: quoteAs(relativePath),
        file: { path: relativePath, quoteAs },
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
      cleanupCommandShortcuts?.()
      cleanupHistoryBindings()
      cleanupAddReviewNoteShortcut()
      pasteCaptureNode.removeEventListener('paste', onLargeTextPaste, { capture: true })
      searchInFilesAction.dispose()
      addToChatAction.dispose()
    }
  }
}
