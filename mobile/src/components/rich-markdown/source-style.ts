import {
  isMarkdownContentByteLengthOverLimit,
  MOBILE_MARKDOWN_EDIT_MAX_BYTES
} from '#shared/editor/markdown/mobile-markdown-document'
import type { DiffBudget } from '#shared/markdown/rich-markdown-source/rich-markdown-diff-budget'
import { reconcileSerializedMarkdown } from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'
import { RICH_MARKDOWN_EDITOR_MARKUP } from './document/document-markup'
import { createRichMarkdownEditorScope } from './document/document-scope'
import { emitChange, setMarkdown } from './editing/editor-content'
import { startEditorSurface } from './editing/editor-surface'

// The desktop reconciles while you type; this runs once per Save, so a long note may take longer.
const SAVE_DIFF_BUDGET: DiffBudget = { steps: 5_000_000, isShared: false }

/** The note opened and written again with nothing edited; `lastMarkdown` is what that writes. */
function reopened(markdown: string) {
  // Inert, so opening the note once more loads none of its images.
  const page = document.implementation.createHTMLDocument('')
  page.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope({
    root: page,
    getDocument: () => page,
    postToHost: () => {},
    promptForUrl: async () => null
  })
  startEditorSurface(scope)
  setMarkdown(scope, markdown, 0)
  emitChange(scope)
  return scope
}

/** The edited note with every line nobody edited as `source` spells it, as the desktop's rich editor saves it. */
export function withSourceStyle(source: string, edited: string): string {
  try {
    const note = reopened(source)
    // The editor writes these back as they are, whatever line endings the body has.
    const head = note.bom + note.frontMatter
    if (!edited.startsWith(head)) {
      return edited
    }
    const bodyOf = (markdown: string) => markdown.slice(head.length)
    const styled =
      head +
      reconcileSerializedMarkdown({
        originalSource: bodyOf(source),
        baseCanonical: bodyOf(note.lastMarkdown),
        edited: bodyOf(edited),
        roundTrip: (body) => bodyOf(reopened(head + body).lastMarkdown),
        budget: SAVE_DIFF_BUDGET,
        maxLength: MOBILE_MARKDOWN_EDIT_MAX_BYTES
      })
    // The file's own spelling can be longer, and the computer refuses a note over the limit.
    return isMarkdownContentByteLengthOverLimit(styled, MOBILE_MARKDOWN_EDIT_MAX_BYTES)
      ? edited
      : styled
  } catch {
    // Only spelling is at stake here, never the edit.
    return edited
  }
}
