import { createDocument, type Editor, type JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { encodeLoadedMarkdownForRichEditor } from '../raw-source/raw-markdown-html'
import { fillEmptyListItems } from '../schema/rich-markdown-normalize'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { isEmptyPageTitleSlot } from '../schema/rich-markdown-placeholder'

export type RichMarkdownPageStarterId =
  | 'todo'
  | 'project-tracker'
  | 'weekly-update'
  | 'feedback-tracker'

export const RICH_MARKDOWN_PAGE_STARTERS: readonly {
  id: RichMarkdownPageStarterId
  markdown: string
}[] = [
  {
    id: 'todo',
    markdown:
      '## Today\n\n### Top priorities\n\n- [ ] Run propulsion test\n- [ ] Verify course calculations\n- [ ] Inspect fuel tanks\n\n### If time allows\n\n- [ ] Inspect radiation shields\n- [ ] Test communication systems\n- [ ] Write status report'
  },
  {
    id: 'project-tracker',
    markdown:
      '## 🔴 Needs immediate attention\n\n- Communication systems test for launch\n\n## ⛰️ Milestones\n\n| Milestone | Status |\n| --- | --- |\n| [ ] Project brief | Complete |\n| [ ] Prototype review | In progress |\n| [ ] Launch readiness | Upcoming |\n\n## ✅ Tasks\n\n| Task | Owner | Status |\n| --- | --- | --- |\n| [ ] Confirm scope | Product | Done |\n| [ ] Review designs | Design | In progress |\n| [ ] Test the core flow | Engineering | Next |\n| [ ] Prepare launch notes | Marketing | Next |'
  },
  {
    id: 'weekly-update',
    markdown:
      '## ✨ Highlights\n\n- Progress made\n\n## ☝️ Needs attention\n\n- Blockers and decisions needing input\n\n## ▶️ Next week\n\n- Upcoming milestones and confirmed commitments\n\n## 🔗 Sources\n\n- Links to sources'
  },
  {
    id: 'feedback-tracker',
    markdown:
      '## 🔎 Top themes\n\n1. Make onboarding easier to follow\n2. Help people find the right resource\n3. Clarify what happens after sharing\n\n## 🗂️ Feedback register\n\n| Theme | Source | Next step |\n| --- | --- | --- |\n| Onboarding | Research notes | Review the first-run flow |\n| Navigation | Team channel | Group related resources |\n| Sharing | Support email | Clarify confirmation copy |\n\n## 📝 Summary\n\nPeople need clearer guidance at key moments. Start with onboarding, then review navigation and sharing.\n\n## ▶️ Follow-ups\n\n- Schedule user interviews for next week'
  }
]

const previewCache = new WeakMap<Editor, Map<RichMarkdownPageStarterId, JSONContent>>()

/** Parse each built-in starter once through the live editor's Markdown parser and cache its JSON AST. */
export function getStarterPreviewDocument(
  editor: Editor | null,
  id: RichMarkdownPageStarterId | null
) {
  const md = editor?.markdown
  const tpl = id ? RICH_MARKDOWN_PAGE_STARTERS.find((item) => item.id === id) : null
  if (!md || !tpl) {
    return null
  }
  const map = previewCache.get(editor) ?? previewCache.set(editor, new Map()).get(editor)!
  return map.get(tpl.id) ?? map.set(tpl.id, md.parse(tpl.markdown)).get(tpl.id)!
}

/** Merge a typed title with a workspace template, always keeping YAML frontmatter before any H1. */
export function buildWorkspaceTemplateDocumentSource(titleMd: string, expanded: string): string {
  const title = titleMd.trim()
  const fm = extractFrontMatter(expanded)
  const rawBody = fm ? fm.body : expanded
  const lead = /^(\r?\n)+/.exec(rawBody)?.[0] ?? ''
  const body = rawBody.slice(lead.length)
  const hasTitle =
    body === title || body.startsWith(`${title}\n`) || body.startsWith(`${title}\r\n`)
  const merged = body ? `${title}\n\n${body}` : fm ? `${title}\n` : title
  return !title || hasTitle ? expanded : fm ? `${fm.raw}${lead || '\n'}${merged}` : merged
}

/** Parse `markdown` through the live codec and replace the empty body in one isolated history step. */
export function insertStarterMarkdownIntoEditor(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  markdown: string,
  replaceTitleH1 = false
): boolean {
  const { state, view } = editor
  const first = state.doc.firstChild
  if (!editor.isEditable || editor.isDestroyed || !editor.markdown || !markdown.trim() || !first) {
    return false
  }
  const encoded = encodeLoadedMarkdownForRichEditor(markdown, codec, { htmlSuperscriptLinks: true })
  const parsed = createDocument(editor.markdown.parse(encoded), editor.schema)
  const doc = fillEmptyListItems(state.tr.replaceWith(0, state.doc.content.size, parsed).doc)
  const docFirst = doc.firstChild
  if (!docFirst) {
    return false
  }
  const startsWithH1 = docFirst.type.name === 'heading' && docFirst.attrs.level === 1
  const emptyTitle = isEmptyPageTitleSlot(first)
  const replaceTitle = replaceTitleH1 && startsWithH1 && emptyTitle
  const dropMatchingTemplateH1 =
    replaceTitleH1 &&
    startsWithH1 &&
    !replaceTitle &&
    docFirst.textContent.trim() === first.textContent.trim()
  const content = dropMatchingTemplateH1 ? doc.content.cut(docFirst.nodeSize) : doc.content
  const tr = closeHistory(
    state.tr.replaceWith(replaceTitle ? 0 : first.nodeSize, state.doc.content.size, content)
  )
  const clearWhitespaceTitle = !replaceTitle && emptyTitle && first.content.size > 0
  if (clearWhitespaceTitle) {
    tr.delete(1, first.nodeSize - 1)
  }
  const s = state.selection
  const pos =
    !replaceTitle && !clearWhitespaceTitle && s.empty && s.from >= 1 && s.from <= first.nodeSize - 1
      ? s.from
      : (tr.doc.firstChild?.nodeSize ?? 2) - 1
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(1, pos))))
  view.dispatch(tr.scrollIntoView())
  view.dispatch(closeHistory(view.state.tr))
  view.focus()
  return true
}
