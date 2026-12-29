import type { Editor } from '@tiptap/react'
import type { Slice } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { handleRichMarkdownImagePaste } from '../images/rich-markdown-paste-image'
import { scheduleRichMarkdownBlobImageImport } from '../images/rich-markdown-blob-image-paste'
import { handleRichMarkdownLargeTextPaste } from './rich-markdown-large-text-paste'
import { handleRichMarkdownTerminalPathPaste } from './rich-markdown-terminal-path-paste'
import type { RichMarkdownSourcePaste } from './rich-markdown-source-paste'
import { inspectRichMarkdownSourceOwningSlice } from './rich-markdown-source-owning-slice'
import { getRichMarkdownVisibleText } from '../review/rich-markdown-visible-text-map'

export type RichMarkdownPasteHandlerArgs = {
  editor: Editor | null
  event: ClipboardEvent
  filePath: string
  worktreeId: string
  runtimeEnvironmentId?: string | null
  sourcePaste: RichMarkdownSourcePaste
  slice?: Slice
  view?: EditorView
}

export function handleRichMarkdownPaste({
  editor,
  event,
  filePath,
  worktreeId,
  runtimeEnvironmentId,
  sourcePaste,
  slice,
  view
}: RichMarkdownPasteHandlerArgs): boolean {
  if (
    handleRichMarkdownImagePaste({
      editor,
      event,
      filePath,
      worktreeId,
      runtimeEnvironmentId
    })
  ) {
    return true
  }
  scheduleRichMarkdownBlobImageImport({
    editor,
    slice,
    filePath,
    worktreeId,
    runtimeEnvironmentId
  })

  const sourceOwningStatus = slice ? inspectRichMarkdownSourceOwningSlice(slice) : null
  if (sourceOwningStatus?.containsSourceOwningNode && slice && view) {
    if (sourceOwningStatus.canPreserve) {
      // Dispatch directly to retain paste/uiEvent metadata that insertContent omits.
      view.dispatch(
        view.state.tr
          .replaceSelection(slice)
          .setMeta('paste', true)
          .setMeta('uiEvent', 'paste')
          .scrollIntoView()
      )
      return true
    }
    const visibleText = getRichMarkdownVisibleText(slice.content)
    if (
      handleRichMarkdownLargeTextPaste(editor, event, {
        plainTextOverride: visibleText,
        htmlTextOverride: ''
      })
    ) {
      return true
    }
    if (visibleText && editor) {
      event.preventDefault()
      view.dispatch(
        view.state.tr
          .insertText(visibleText)
          .setMeta('paste', true)
          .setMeta('uiEvent', 'paste')
          .scrollIntoView()
      )
    }
    return true
  }

  if (handleRichMarkdownTerminalPathPaste(editor, event)) {
    return true
  }
  if (view && sourcePaste.handlePaste(editor, view, event, true)) {
    return true
  }

  return handleRichMarkdownLargeTextPaste(editor, event)
}
