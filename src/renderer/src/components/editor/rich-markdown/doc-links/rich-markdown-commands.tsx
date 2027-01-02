import type React from 'react'
import type { Editor } from '@tiptap/react'
import type { MarkdownDocument } from '#shared/file-listing/file-document'
import {
  getMarkdownDocCompletionTarget,
  stripMarkdownExtension
} from '../../markdown/documents/markdown-doc-links'
import { getDocIndex } from './rich-markdown-doc-link-storage'

export type DocLinkMenuState = {
  query: string
  // Start at the first bracket so committing replaces the complete trigger text.
  from: number
  to: number
  left: number
  top: number
}

export type DocLinkMenuRow =
  | { kind: 'document'; document: MarkdownDocument }
  | { kind: 'action'; id: string; label: string; run: (editor: Editor) => void }

// Needs block start, whitespace, `(` or CJK (unspaced) before; stops at brackets, `|` and newlines.
const DOC_LINK_TRIGGER_REGEX =
  /(^|[\s(\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\uFF01-\uFF60“”‘’…—])\[\[([^[\]|\r\n]*)$/u

/** Insert the atom directly for one undo step without a transient preview-decoration flicker. */
function runDocLinkCommand(
  editor: Editor,
  menu: { from: number; to: number },
  document: MarkdownDocument
): void {
  const storage = editor.storage.markdownDocLink
  const target = getMarkdownDocCompletionTarget(
    document,
    stripMarkdownExtension(document.relativePath),
    storage && getDocIndex(storage)
  )
  editor
    .chain()
    .focus()
    .deleteRange({ from: menu.from, to: menu.to })
    .insertContentAt(menu.from, { type: 'markdownDocLink', attrs: { target } })
    .run()
}

export function commitRow(editor: Editor, menu: DocLinkMenuState, row: DocLinkMenuRow): void {
  if (row.kind === 'document') {
    runDocLinkCommand(editor, menu, row.document)
    return
  }
  editor.chain().focus().deleteRange({ from: menu.from, to: menu.to }).run()
  row.run(editor)
}

/** Clear the menu on every rejected trigger so leaving its region closes the old popover. */
export function syncDocLinkMenu(
  editor: Editor,
  root: HTMLDivElement | null,
  setDocLinkMenu: React.Dispatch<React.SetStateAction<DocLinkMenuState | null>>
): void {
  // Stays open while an IME composes; the composing text is already in the doc.
  if (!root || !editor.isEditable) {
    setDocLinkMenu(null)
    return
  }

  const { state, view } = editor
  const { selection } = state
  if (!selection.empty) {
    setDocLinkMenu(null)
    return
  }

  const { $from } = selection
  if (!$from.parent.isTextblock) {
    setDocLinkMenu(null)
    return
  }

  // Code contexts treat wiki-link syntax as literal text.
  if ($from.parent.type.spec.code) {
    setDocLinkMenu(null)
    return
  }
  if (editor.isActive('code')) {
    setDocLinkMenu(null)
    return
  }

  const blockTextBeforeCursor = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0')
  const match = blockTextBeforeCursor.match(DOC_LINK_TRIGGER_REGEX)
  if (!match) {
    setDocLinkMenu(null)
    return
  }

  // match.index includes the preceding boundary; lastIndexOf finds the unique opener without deleting that whitespace or parenthesis.
  const bracketOffset = blockTextBeforeCursor.lastIndexOf('[[')
  const from = selection.from - ($from.parentOffset - bracketOffset)

  const coords = view.coordsAtPos(selection.from)
  const rect = root.getBoundingClientRect()

  setDocLinkMenu({
    query: match[2] ?? '',
    from,
    to: selection.from,
    left: coords.left - rect.left,
    top: coords.bottom - rect.top + 8
  })
}
