import type { EditorDiscardGeneration } from '../../save/flush/editor-discard-epoch'
import { useEffect } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { Editor } from '@tiptap/react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import { encodeLoadedMarkdownForRichEditor } from '../raw-source/raw-markdown-html'
import { syncDocLinkMenu, type DocLinkMenuState } from '../doc-links/rich-markdown-commands'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import {
  readRichMarkdownSelection,
  setClampedRichMarkdownSelection
} from '../viewport/rich-markdown-selection-restore'
import { syncSlashMenu } from '../commands/rich-markdown-slash-commands'
import type { SlashMenuState } from '../commands/rich-markdown-slash-command-primitives'
import {
  createRichMarkdownImageResolverContext,
  setRichMarkdownImageResolverContext
} from '../images/rich-markdown-image-context'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { notifyStaleViewEditRejected } from '../../save/flush/editor-stale-view-edit'
import { useAppStore } from '@/store/index'

type RichMarkdownProgrammaticSyncOptions = {
  codec: RichMarkdownEditorCodec
  content: string
  docLinkMenuSetter: Dispatch<SetStateAction<DocLinkMenuState | null>>
  editor: Editor | null
  fileId: string
  filePath: string
  externalSshTargetId?: string
  /** Commits this view's delayed typing to the store now. */
  flushPendingSerialization: () => boolean
  isApplyingProgrammaticUpdateRef: MutableRefObject<boolean>
  lastCommittedMarkdownRef: MutableRefObject<string>
  onContentChangeRef: MutableRefObject<(content: string) => void>
  originalSourceRef: MutableRefObject<string>
  baseCanonicalRef: MutableRefObject<string>
  markdownDocuments?: MarkdownDocument[]
  rootRef: MutableRefObject<HTMLDivElement | null>
  runtimeTarget: RuntimeClientTarget | null
  /** Pending debounced commit, based on the text this view last synced. */
  serializeTimerRef: MutableRefObject<number | null>
  pendingEditGenerationRef: MutableRefObject<EditorDiscardGeneration | null>
  slashMenuSetter: Dispatch<SetStateAction<SlashMenuState | null>>
  worktreeId: string
  worktreeRoot: string | null
}

type RichMarkdownEditorStorage = {
  markdownDocLink: {
    documents: MarkdownDocument[]
  }
}

function withProgrammaticUpdateFlag(flagRef: MutableRefObject<boolean>, run: () => void): void {
  flagRef.current = true
  try {
    run()
  } finally {
    flagRef.current = false
  }
}

export function useRichMarkdownProgrammaticSync({
  codec,
  content,
  docLinkMenuSetter,
  editor,
  fileId,
  filePath,
  externalSshTargetId,
  flushPendingSerialization,
  isApplyingProgrammaticUpdateRef,
  lastCommittedMarkdownRef,
  onContentChangeRef,
  originalSourceRef,
  baseCanonicalRef,
  markdownDocuments,
  rootRef,
  runtimeTarget,
  serializeTimerRef,
  pendingEditGenerationRef,
  slashMenuSetter,
  worktreeId,
  worktreeRoot
}: RichMarkdownProgrammaticSyncOptions): void {
  useEffect(() => {
    if (!editor) {
      return
    }
    withProgrammaticUpdateFlag(isApplyingProgrammaticUpdateRef, () => {
      setRichMarkdownImageResolverContext(
        editor,
        createRichMarkdownImageResolverContext({
          filePath,
          externalSshTargetId,
          runtimeTarget,
          worktreeId,
          worktreeRoot
        })
      )
    })
  }, [
    editor,
    externalSshTargetId,
    filePath,
    isApplyingProgrammaticUpdateRef,
    runtimeTarget,
    worktreeId,
    worktreeRoot
  ])

  useEffect(() => {
    if (!editor || !markdownDocuments) {
      return
    }
    withProgrammaticUpdateFlag(isApplyingProgrammaticUpdateRef, () => {
      const storage = editor.storage as unknown as RichMarkdownEditorStorage
      storage.markdownDocLink.documents = markdownDocuments
      editor.view.dispatch(editor.state.tr.setMeta('docLinksUpdated', true))
    })
  }, [editor, isApplyingProgrammaticUpdateRef, markdownDocuments])

  useEffect(() => {
    if (!editor) {
      return
    }
    const editGeneration = pendingEditGenerationRef.current
    const discarded = editGeneration?.discarded === true
    const pendingTimer = serializeTimerRef.current
    if (content === lastCommittedMarkdownRef.current && !(pendingTimer !== null && discarded)) {
      return
    }
    const viewMarkdown = editor.getMarkdown()
    const matchesSharedText = viewMarkdown === content
    if (pendingTimer !== null) {
      if (
        !discarded &&
        !matchesSharedText &&
        viewMarkdown !== baseCanonicalRef.current &&
        diskTextLandedUnderTyping(fileId)
      ) {
        // Why: committed now, the typing is the draft the changed-on-disk banner keeps; applying the
        // disk text would drop it.
        flushPendingSerialization()
        return
      }
      window.clearTimeout(pendingTimer)
      serializeTimerRef.current = null
      if (!discarded && !matchesSharedText) {
        notifyStaleViewEditRejected(editGeneration)
      }
    }
    if (matchesSharedText) {
      // Adopt fresh source bytes without replacing an already matching document.
      lastCommittedMarkdownRef.current = content
      originalSourceRef.current = content
      baseCanonicalRef.current = content
      if (pendingTimer !== null) {
        onContentChangeRef.current(content)
      }
      return
    }
    withProgrammaticUpdateFlag(isApplyingProgrammaticUpdateRef, () => {
      applyExternalRichMarkdownContent(
        editor,
        content,
        lastCommittedMarkdownRef,
        originalSourceRef,
        baseCanonicalRef,
        codec
      )
    })
    if (pendingTimer !== null) {
      // Why: republishing the shared text recomputes the dirty flag this view's typing raised.
      onContentChangeRef.current(content)
    }
    syncSlashMenu(editor, rootRef.current, slashMenuSetter)
    syncDocLinkMenu(editor, rootRef.current, docLinkMenuSetter)
  }, [
    content,
    codec,
    docLinkMenuSetter,
    editor,
    fileId,
    flushPendingSerialization,
    isApplyingProgrammaticUpdateRef,
    lastCommittedMarkdownRef,
    onContentChangeRef,
    pendingEditGenerationRef,
    originalSourceRef,
    baseCanonicalRef,
    rootRef,
    serializeTimerRef,
    slashMenuSetter
  ])
}

/** A clean tab's reload landed while this view still held its typing: the tab is dirty, the loader
 *  has marked it changed on disk and no view has handed the store a draft yet. */
function diskTextLandedUnderTyping(fileId: string): boolean {
  const state = useAppStore.getState()
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  return (
    state.editorDrafts[fileId] === undefined &&
    file?.isDirty === true &&
    file.externalMutation === 'changed'
  )
}

function applyExternalRichMarkdownContent(
  editor: Editor,
  content: string,
  lastCommittedMarkdownRef: MutableRefObject<string>,
  originalSourceRef: MutableRefObject<string>,
  baseCanonicalRef: MutableRefObject<string>,
  codec: RichMarkdownEditorCodec
): void {
  try {
    const hadFocus = editor.isFocused
    const selection = readRichMarkdownSelection(editor)
    // Exclude other views’ edits/reloads from this view’s undo so it cannot revert or resurrect their text.
    editor
      .chain()
      .setMeta('addToHistory', false)
      .setContent(
        encodeLoadedMarkdownForRichEditor(content, codec, { htmlSuperscriptLinks: true }),
        {
          contentType: 'markdown',
          emitUpdate: false
        }
      )
      .run()
    // Normalize empty lists without splitting soft-wrapped prose, matching initial editor loading.
    normalizeEmptyListItems(editor)
    lastCommittedMarkdownRef.current = content
    // Adopt external source style so later edits cannot revive the pre-reload formatting.
    originalSourceRef.current = content
    baseCanonicalRef.current = editor.getMarkdown()
    // Replacing the document moves the caret to its end, also in a view without focus.
    setClampedRichMarkdownSelection(editor, selection)
    if (hadFocus) {
      editor.commands.focus()
    }
  } catch (err) {
    console.error('[RichMarkdownEditor] failed to apply external content update', err)
  }
}
