import { createDocument, type Editor, type JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { DOMSerializer } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import { encodeLoadedMarkdownForRichEditor } from '../raw-source/raw-markdown-html'
import { fillEmptyListItems } from '../schema/rich-markdown-normalize'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { TABLE_CELL_CHECKBOX_NODE } from '../tables/rich-markdown-cell-checkbox'
import { isEmptyPageTitleSlot } from '../schema/rich-markdown-placeholder'

const STARTER_IDS = ['todo', 'project-tracker', 'weekly-update', 'feedback-tracker'] as const
export type RichMarkdownPageStarterId = (typeof STARTER_IDS)[number]
const STARTERS: Record<RichMarkdownPageStarterId, string> = {
  todo: '## Today\n\n### Top priorities\n\n- [ ] Run propulsion test\n- [ ] Verify course calculations\n- [ ] Inspect fuel tanks\n\n### If time allows\n\n- [ ] Inspect radiation shields\n- [ ] Test communication systems\n- [ ] Write status report',
  'project-tracker':
    '## 🔴 Needs immediate attention\n\n- Communication systems test for launch\n\n## ⛰️ Milestones\n\n| Milestone | Status |\n| --- | --- |\n| [ ] Project brief | Complete |\n| [ ] Prototype review | In progress |\n| [ ] Launch readiness | Upcoming |\n\n## ✅ Tasks\n\n| Task | Owner | Status |\n| --- | --- | --- |\n| [ ] Confirm scope | Product | Done |\n| [ ] Review designs | Design | In progress |\n| [ ] Test the core flow | Engineering | Next |\n| [ ] Prepare launch notes | Marketing | Next |',
  'weekly-update':
    '## ✨ Highlights\n\n- Progress made\n\n## ☝️ Needs attention\n\n- Blockers and decisions needing input\n\n## ▶️ Next week\n\n- Upcoming milestones and confirmed commitments\n\n## 🔗 Sources\n\n- Links to sources',
  'feedback-tracker':
    '## 🔎 Top themes\n\n1. Make onboarding easier to follow\n2. Help people find the right resource\n3. Clarify what happens after sharing\n\n## 🗂️ Feedback register\n\n| Theme | Source | Next step |\n| --- | --- | --- |\n| Onboarding | Research notes | Review the first-run flow |\n| Navigation | Team channel | Group related resources |\n| Sharing | Support email | Clarify confirmation copy |\n\n## 📝 Summary\n\nPeople need clearer guidance at key moments. Start with onboarding, then review navigation and sharing.\n\n## ▶️ Follow-ups\n\n- Schedule user interviews for next week'
}
export const RICH_MARKDOWN_PAGE_STARTERS = STARTER_IDS.map((id) => ({ id, markdown: STARTERS[id] }))

const previewCache = new WeakMap<Editor, Map<RichMarkdownPageStarterId, JSONContent>>()

export function getStarterPreviewDocument(ed: Editor | null, id: RichMarkdownPageStarterId | null) {
  if (!ed?.markdown || !id || !(id in STARTERS)) {
    return null
  }
  const map = previewCache.get(ed) ?? previewCache.set(ed, new Map()).get(ed)!
  return map.get(id) ?? map.set(id, ed.markdown.parse(STARTERS[id])).get(id)!
}

/** The starter as the editor will draw it, with each word in a span that CSS fades in by its index. */
export function renderStarterPreview(ed: Editor, id: RichMarkdownPageStarterId) {
  const doc = createDocument(getStarterPreviewDocument(ed, id), ed.schema)
  const nodes = DOMSerializer.nodesFromSchema(ed.schema)
  // Its copied form is the text `[ ]`; the preview draws the box.
  const box = ['input', { type: 'checkbox' }]
  nodes[TABLE_CELL_CHECKBOX_NODE] = () => ['span', { class: 'rich-markdown-cell-checkbox' }, box]
  const marks = DOMSerializer.marksFromSchema(ed.schema)
  const out = new DOMSerializer(nodes, marks).serializeFragment(doc.content)
  const wrap = (part: string) => {
    const word = document.createElement('span')
    word.className = 'rich-markdown-page-starter-word motion-reduce:animate-none!'
    word.textContent = part
    return part.trim() ? word : part
  }
  const texts = [...out.querySelectorAll('*')].flatMap((el) =>
    [...el.childNodes].filter((node) => node instanceof Text)
  )
  texts.forEach((text) => text.replaceWith(...text.data.split(/(\s+)/).map(wrap)))
  const word = '.rich-markdown-page-starter-word'
  const step = Math.min(18, 570 / out.querySelectorAll(word).length)
  let index = 0
  // List items and checkboxes share the delay of the word after them, so none shows before its text.
  const timed = `li, label, .rich-markdown-cell-checkbox, ${word}`
  out.querySelectorAll<HTMLElement>(timed).forEach((el) => {
    el.style.animationDelay = `${Math.round(index * step)}ms`
    index += el.matches(word) ? 1 : 0
  })
  return out
}

/** Merge a typed title with a workspace template, always keeping YAML frontmatter before any H1. */
export function buildWorkspaceTemplateDocumentSource(titleMd: string, expanded: string): string {
  const title = titleMd.trim()
  const fm = extractFrontMatter(expanded)
  const rawBody = fm ? fm.body : expanded
  const lead = /^(\r?\n)+/.exec(rawBody)?.[0] ?? ''
  const body = rawBody.slice(lead.length)
  const h1 = /^ {0,3}#(?:[ \t]+[^\r\n]*)?(?=\r?\n|$)/.exec(body)?.[0]
  const same = Boolean(h1 && markdownPlainText(h1) === markdownPlainText(title))
  const merged = same
    ? `${title}${body.slice(h1!.length)}`
    : body
      ? `${title}\n\n${body}`
      : `${title}${fm ? '\n' : ''}`
  return !title ? expanded : fm ? `${fm.raw}${lead || '\n'}${merged}` : merged
}

/** Parse `markdown` through the live codec and replace the empty body in one isolated history step. */
export function insertStarterMarkdownIntoEditor(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  markdown: string,
  replaceTitleH1 = false
): boolean {
  if (editor.isDestroyed || !editor.isEditable || !editor.markdown || !markdown.trim()) {
    return false
  }
  const { state, view } = editor
  const first = state.doc.firstChild
  if (view.composing || !first) {
    return false
  }
  const encoded = encodeLoadedMarkdownForRichEditor(markdown, codec, { htmlSuperscriptLinks: true })
  const parsed = createDocument(editor.markdown.parse(encoded), editor.schema)
  const doc = fillEmptyListItems(state.tr.replaceWith(0, state.doc.content.size, parsed).doc)
  const docFirst = doc.firstChild
  if (!docFirst) {
    return false
  }
  const h1 = replaceTitleH1 && docFirst.type.name === 'heading' && docFirst.attrs.level === 1
  const empty = isEmptyPageTitleSlot(first)
  const replace = h1 && empty
  const drop = h1 && !replace && docFirst.textContent.trim() === first.textContent.trim()
  const content = drop ? doc.content.cut(docFirst.nodeSize) : doc.content
  const tr = closeHistory(
    state.tr.replaceWith(replace ? 0 : first.nodeSize, state.doc.content.size, content)
  )
  const clearWs = !replace && empty && first.content.size > 0
  if (clearWs) {
    tr.delete(1, first.nodeSize - 1)
  }
  const s = state.selection
  const keepPos = !replace && !clearWs && s.empty && s.from >= 1 && s.from <= first.nodeSize - 1
  const pos = keepPos ? s.from : (tr.doc.firstChild?.nodeSize ?? 2) - 1
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(1, pos))))
  view.dispatch(tr.scrollIntoView())
  view.dispatch(closeHistory(view.state.tr))
  view.focus()
  return true
}
