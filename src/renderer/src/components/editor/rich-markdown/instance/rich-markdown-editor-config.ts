import type { EditorDiscardGeneration } from '../../save/flush/editor-discard-epoch'
import { handleRichMarkdownViewportReveal } from '../viewport/rich-markdown-viewport'
import { restoreRichMarkdownSelection } from '../viewport/rich-markdown-selection-restore'
import type { Editor, UseEditorOptions } from '@tiptap/react'
import type { EditorView } from '@tiptap/pm/view'
import { handleRichMarkdownCut } from '../clipboard/rich-markdown-cut-handler'
import { handleRichMarkdownPaste } from '../clipboard/rich-markdown-paste-handler'
import type { RichMarkdownSourcePaste } from '../clipboard/rich-markdown-source-paste'
import { handleRichMarkdownPasteAdmission } from '../clipboard/rich-markdown-paste-admission'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { autoFocusRichEditor } from './rich-markdown-auto-focus'
import { syncSlashMenu } from '../commands/rich-markdown-slash-commands'
import type {
  SlashCommand,
  SlashMenuState
} from '../commands/rich-markdown-slash-command-primitives'
import {
  syncDocLinkMenu,
  type DocLinkMenuRow,
  type DocLinkMenuState
} from '../doc-links/rich-markdown-commands'
import { isSingleEmptyTopLevelOrderedList } from '../lists/rich-markdown-list-continuation'
import type { LinkBubbleState } from '../links/RichMarkdownLinkBubble'
import {
  handleRichMarkdownEditorClick,
  type ActivateMarkdownLink
} from '../links/rich-markdown-editor-click-routing'
import { createRichMarkdownLinkDomEventHandlers } from '../links/rich-markdown-link-dom-events'
import { createRichMarkdownKeyHandler } from '../commands/rich-markdown-key-handler'
import { captureViewEditGeneration } from '../../save/flush/editor-stale-view-edit'
import {
  createRichMarkdownImageResolverContext,
  setRichMarkdownImageResolverContext
} from '../images/rich-markdown-image-context'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRichMarkdownSpellcheckAttribute } from './rich-markdown-spellcheck'
import type { MutableRefObject, Dispatch, RefObject, SetStateAction } from 'react'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import { setRichMarkdownCommittedSource } from '../document/rich-markdown-source-blocks'
import { leaveFocusToNoteBox } from '@/components/diff-comments/note-edit-focus'
import { wasViewLeftInSavedNote } from '@/components/diff-comments/use-note-box-in-use'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { keepLoadedCodeEmphasis } from '../document/rich-markdown-code-emphasis'
import type { RichMarkdownHtmlSuperscriptLinkContext } from '../citations/rich-markdown-html-superscript-link-context'
import { openSelectedHtmlSuperscriptLink } from '../links/rich-markdown-selected-link-actions'

export type EditorConfigParams = {
  codec: RichMarkdownEditorCodec
  htmlSuperscriptLinkContext: RichMarkdownHtmlSuperscriptLinkContext
  content: string
  filePath: string
  scrollCacheKey: string
  noteViewKey: string
  viewStateId: string
  worktreeId: string
  worktreeRoot: string | null
  externalSshTargetId?: string
  runtimeEnvironmentId?: string | null
  isMac: boolean
  richMarkdownSpellcheckEnabled: boolean
  pageTitleMode: boolean
  /** The document owner's transport, for image reads. */
  runtimeTarget: RuntimeClientTarget | null
  activateMarkdownLink: ActivateMarkdownLink
  rootRef: MutableRefObject<HTMLDivElement | null>
  editorRef: MutableRefObject<Editor | null>
  lastCommittedMarkdownRef: MutableRefObject<string>
  originalSourceRef: MutableRefObject<string>
  baseCanonicalRef: MutableRefObject<string>
  reconcileRoundTripRef: MutableRefObject<(markdown: string) => string | null>
  onContentChangeRef: MutableRefObject<(content: string) => void>
  onDirtyStateHintRef: MutableRefObject<(dirty: boolean) => void>
  onSaveRef: MutableRefObject<(content: string) => void>
  onOpenDocLinkRef: MutableRefObject<((target: string) => void) | undefined>
  isEditingLinkRef: MutableRefObject<boolean>
  slashMenuRef: MutableRefObject<SlashMenuState | null>
  filteredSlashCommandsRef: MutableRefObject<SlashCommand[]>
  selectedCommandIndexRef: MutableRefObject<number>
  docLinkMenuRef: MutableRefObject<DocLinkMenuState | null>
  filteredDocLinkRowsRef: MutableRefObject<DocLinkMenuRow[]>
  selectedDocLinkIndexRef: MutableRefObject<number>
  handleLocalImagePickRef: MutableRefObject<() => void>
  handleEmojiPickRef: MutableRefObject<(menu: SlashMenuState) => void>
  typedEmptyOrderedListMarkerRef: MutableRefObject<boolean>
  cancelAutoFocusRef: MutableRefObject<(() => void) | null>
  /** False while another split has the keyboard. */
  autoFocusOwnerRef: RefObject<boolean>
  fileId: string
  serializeTimerRef: MutableRefObject<number | null>
  /** Discard generation when the pending serialization began. */
  pendingEditGenerationRef: MutableRefObject<EditorDiscardGeneration | null>
  isInitializingRef: MutableRefObject<boolean>
  isApplyingProgrammaticUpdateRef: MutableRefObject<boolean>
  markdownCommentsRef: MutableRefObject<DiffComment[]>
  markdownSourceLineOffsetRef: MutableRefObject<number>
  /** Returns true when the pending edit was rejected instead of committed. */
  flushPendingSerialization: () => boolean
  openSearchRef: MutableRefObject<() => void>
  openAnnotationPopoverRef: MutableRefObject<(requireLiveSelection?: boolean) => boolean>
  syncAnnotationTarget: (editor: Editor) => void
  clearAnnotationTarget: () => void
  scrollRichMarkdownReviewNoteCardIntoView: (commentId: string) => void
  setIsEditingLink: Dispatch<SetStateAction<boolean>>
  setLinkBubble: Dispatch<SetStateAction<LinkBubbleState | null>>
  setSelectedCommandIndex: Dispatch<SetStateAction<number>>
  setSelectedDocLinkIndex: Dispatch<SetStateAction<number>>
  setSlashMenu: Dispatch<SetStateAction<SlashMenuState | null>>
  setDocLinkMenu: Dispatch<SetStateAction<DocLinkMenuState | null>>
}

type StableEditorConfigParams = Pick<
  EditorConfigParams,
  | 'codec'
  | 'htmlSuperscriptLinkContext'
  | 'filePath'
  | 'worktreeId'
  | 'worktreeRoot'
  | 'externalSshTargetId'
  | 'runtimeEnvironmentId'
  | 'isMac'
  | 'richMarkdownSpellcheckEnabled'
  | 'runtimeTarget'
  | 'fileId'
> & { sourcePaste: RichMarkdownSourcePaste }

export function createRichMarkdownEditorConfig(
  readParams: () => EditorConfigParams,
  initialContent: string,
  stable: StableEditorConfigParams
): UseEditorOptions {
  const {
    codec,
    htmlSuperscriptLinkContext,
    filePath,
    worktreeId,
    worktreeRoot,
    externalSshTargetId,
    runtimeEnvironmentId,
    isMac,
    richMarkdownSpellcheckEnabled,
    runtimeTarget,
    fileId,
    sourcePaste
  } = stable

  const linkDomEvents = createRichMarkdownLinkDomEventHandlers({
    filePath,
    htmlSuperscriptLinkContext,
    isMac,
    worktreeId,
    worktreeRoot,
    onDismissLinkBubble: () => {
      const current = readParams()
      current.setIsEditingLink(false)
      current.setLinkBubble(null)
    },
    handleClick: (view: EditorView, pos: number, event: MouseEvent) => {
      const current = readParams()
      current.setIsEditingLink(false)
      current.setLinkBubble(null)
      return handleRichMarkdownEditorClick({
        activateMarkdownLink: current.activateMarkdownLink,
        editorRef: current.editorRef,
        event,
        filePath,
        htmlSuperscriptLinkContext,
        isMac,
        markdownCommentsRef: current.markdownCommentsRef,
        markdownSourceLineOffsetRef: current.markdownSourceLineOffsetRef,
        onOpenDocLinkRef: current.onOpenDocLinkRef,
        pos,
        rootRef: current.rootRef,
        runtimeEnvironmentId,
        scrollRichMarkdownReviewNoteCardIntoView: current.scrollRichMarkdownReviewNoteCardIntoView,
        view,
        worktreeId,
        worktreeRoot
      })
    }
  })

  const heldTabKeys = new Set<string>()

  return {
    immediatelyRender: false,
    content: initialContent,
    contentType: 'markdown' as const,
    // Nothing listens for Tiptap's delete event, and computing it froze the window after a large paste.
    enableCoreExtensions: { delete: false },
    editorProps: {
      ...sourcePaste.editorProps,
      handleScrollToSelection: handleRichMarkdownViewportReveal,
      attributes: {
        class: 'rich-markdown-editor',
        spellcheck: getRichMarkdownSpellcheckAttribute(richMarkdownSpellcheckEnabled)
      },
      handleDOMEvents: {
        cut: handleRichMarkdownCut,
        paste: (view, event) => {
          sourcePaste.startPaste()
          return handleRichMarkdownPasteAdmission({
            editor: readParams().editorRef.current,
            event,
            filePath,
            worktreeId,
            runtimeEnvironmentId,
            view
          })
        },
        ...linkDomEvents.domEvents
      },
      handlePaste: (view, event, slice) =>
        handleRichMarkdownPaste({
          editor: readParams().editorRef.current,
          event,
          filePath,
          worktreeId,
          runtimeEnvironmentId,
          sourcePaste,
          slice,
          view
        }),
      handleTextInput: (view, from, to, text) => {
        const current = readParams()
        current.typedEmptyOrderedListMarkerRef.current = false
        if (text !== ' ' || from !== to || !view.state.selection.empty) {
          return false
        }
        const { $from } = view.state.selection
        const beforeCursor = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0')
        current.typedEmptyOrderedListMarkerRef.current = /^\d+\.$/.test(beforeCursor)
        return false
      },
      handleKeyDown: (view, event) => {
        // The key that opened the tab must not type over the restored selection while it is held.
        if (event.repeat && heldTabKeys.has(event.key)) {
          return true
        }
        heldTabKeys.delete(event.key)
        const current = readParams()
        return createRichMarkdownKeyHandler({
          ...current,
          linkBubbleOwnerId: codec.transport.key,
          openSelectedHtmlSuperscriptLink: () =>
            openSelectedHtmlSuperscriptLink({
              activateMarkdownLink: current.activateMarkdownLink,
              context: htmlSuperscriptLinkContext,
              editor: current.editorRef.current,
              root: current.rootRef.current,
              runtimeEnvironmentId
            })
        })(view, event)
      },
      // Shift clicks route only through the DOM handler, including modifier changes during a click.
      handleClick: linkDomEvents.handleProseMirrorClick
    },
    onFocus: () => {
      window.api.ui.setMarkdownEditorFocused(true)
    },
    onBlur: () => {
      const current = readParams()
      window.api.ui.setMarkdownEditorFocused(false)
      current.clearAnnotationTarget()
      current.flushPendingSerialization()
    },
    // Not in onCreate: that comes from a timer, after the keyboard can already be here.
    onMount: ({ editor: nextEditor }) => {
      const current = readParams()
      // Repair empty lists while keeping hard-wrapped prose in one paragraph for CSS reflow.
      normalizeEmptyListItems(nextEditor)
      current.lastCommittedMarkdownRef.current = current.content
      // Seed raw/canonical reconciliation so the first edit preserves source style instead of canonicalizing the whole file.
      current.originalSourceRef.current = current.content
      keepLoadedCodeEmphasis(nextEditor.state.doc)
      current.baseCanonicalRef.current = nextEditor.getMarkdown()
      setRichMarkdownCommittedSource(nextEditor, current.content)
      restoreRichMarkdownSelection(nextEditor, current.scrollCacheKey)
      current.isInitializingRef.current = false
    },
    onCreate: ({ editor: nextEditor }) => {
      const current = readParams()
      current.cancelAutoFocusRef.current?.()
      const active = document.activeElement
      const leftInNote = wasViewLeftInSavedNote(current.noteViewKey)
      if (
        active?.getAttribute('data-tab-id') === current.viewStateId &&
        active.getAttribute('data-active') === 'true'
      ) {
        // The tab still has focus. Apply the restored selection before the next keystroke.
        heldTabKeys.add('Enter').add(' ')
        if (leftInNote) {
          leaveFocusToNoteBox(document.body)
        } else {
          nextEditor.view.focus()
        }
        return
      }
      if (leftInNote) {
        return
      }
      current.cancelAutoFocusRef.current = autoFocusRichEditor(
        nextEditor,
        current.rootRef.current,
        { shouldFocus: () => current.autoFocusOwnerRef.current }
      )
    },
    onBeforeCreate: ({ editor: nextEditor }) => {
      setRichMarkdownImageResolverContext(
        nextEditor,
        createRichMarkdownImageResolverContext({
          filePath,
          externalSshTargetId,
          runtimeTarget,
          worktreeId,
          worktreeRoot
        })
      )
    },
    onUpdate: ({ editor: nextEditor }) => {
      const current = readParams()
      syncSlashMenu(nextEditor, current.rootRef.current, current.setSlashMenu)
      syncDocLinkMenu(nextEditor, current.rootRef.current, current.setDocLinkMenu)
      if (!isSingleEmptyTopLevelOrderedList(nextEditor)) {
        current.typedEmptyOrderedListMarkerRef.current = false
      }
      if (current.isInitializingRef.current || current.isApplyingProgrammaticUpdateRef.current) {
        return
      }
      current.onDirtyStateHintRef.current(true)
      if (current.serializeTimerRef.current !== null) {
        window.clearTimeout(current.serializeTimerRef.current)
      } else {
        current.pendingEditGenerationRef.current = captureViewEditGeneration(fileId)
      }
      current.serializeTimerRef.current = window.setTimeout(() => {
        readParams().flushPendingSerialization()
      }, 300)
    },
    onSelectionUpdate: ({ editor: nextEditor }) => {
      const current = readParams()
      // Restoring a caret after "/" or "[[" must not open a menu.
      if (current.isInitializingRef.current) {
        return
      }
      syncSlashMenu(nextEditor, current.rootRef.current, current.setSlashMenu)
      syncDocLinkMenu(nextEditor, current.rootRef.current, current.setDocLinkMenu)
      current.syncAnnotationTarget(nextEditor)
      if (current.isEditingLinkRef.current) {
        current.setIsEditingLink(false)
        current.setLinkBubble(null)
      }
    }
  }
}
