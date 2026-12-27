import type { RichMarkdownEditorHost } from './document-host-seams'
import { createRichMarkdownEditorScope } from './document-scope'
import { RICH_MARKDOWN_EDITOR_MARKUP } from './document-markup'
import { startEditorSurface } from '../editing/editor-surface'
import { markdownToHtml } from '../serialization/markdown-to-html'

/** A page host that posts nowhere and cancels every prompt. */
export function quietRichMarkdownEditorHost(
  overrides: Partial<RichMarkdownEditorHost> = {}
): RichMarkdownEditorHost {
  return {
    postToHost: () => {},
    promptForUrl: async () => null,
    ...overrides
  }
}

// Render then serialize real DOM and compare original source: two implementations can agree while both lose numbering.
// Real closest/children/cloneNode/checked semantics prevent fixtures inventing structures renderer never produces.
export function openEditorSurface(markdown: string, options: { editable?: boolean } = {}) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
  scope.editable = options.editable ?? true
  startEditorSurface(scope)
  const editor = document.getElementById('editor')!
  editor.innerHTML = markdownToHtml(scope, markdown)
  return { scope, editor, html: editor.innerHTML }
}
