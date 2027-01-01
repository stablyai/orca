import {
  isMarkdownContentByteLengthOverLimit,
  MOBILE_MARKDOWN_EDIT_MAX_BYTES
} from '#shared/editor/markdown/mobile-markdown-document'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import type { DiffBudget } from '#shared/markdown/rich-markdown-source/rich-markdown-diff-budget'
import { reconcileSerializedMarkdown } from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'
import { RICH_MARKDOWN_EDITOR_MARKUP } from './document/document-markup'
import { createRichMarkdownEditorScope } from './document/document-scope'
import { emitChange, setMarkdown } from './editing/editor-content'
import { startEditorSurface } from './editing/editor-surface'

// The desktop reconciles while you type; this runs once per Save, so a long note may take longer.
const SAVE_DIFF_BUDGET: DiffBudget = { steps: 1_000_000, isShared: false }

/** The note opened in an editor of its own, away from the page. */
function opened(markdown: string) {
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
  return scope
}

/** What an opened note writes with nothing edited. */
function rewritten(scope: ReturnType<typeof opened>): string {
  emitChange(scope)
  return scope.lastMarkdown
}

/** The edited note with every line nobody edited as `source` spells it, as the desktop's rich editor saves it. */
export async function withSourceStyle(source: string, edited: string): Promise<string> {
  try {
    const note = opened(source)
    // The editor writes these back as they are, whatever line endings the body has.
    const head = note.bom + note.frontMatter
    if (!edited.startsWith(head)) {
      return edited
    }
    // A long note takes a while, so the page gets its turn between the steps.
    await yieldToEventLoop()
    const canonical = rewritten(note)
    await yieldToEventLoop()
    const bodyOf = (markdown: string) => markdown.slice(head.length)
    const styled =
      head +
      reconcileSerializedMarkdown({
        originalSource: bodyOf(source),
        baseCanonical: bodyOf(canonical),
        edited: bodyOf(edited),
        roundTrip: (body) => bodyOf(rewritten(opened(head + body))),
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
