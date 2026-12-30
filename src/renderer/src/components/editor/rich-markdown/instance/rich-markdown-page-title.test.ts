// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { TABLE_CELL_CHECKBOX_NODE } from '../tables/rich-markdown-cell-checkbox'
import {
  handleRichMarkdownPageTitleEnter,
  isEmptyPageBodyForStarters
} from '../schema/rich-markdown-placeholder'
import {
  buildWorkspaceTemplateDocumentSource,
  getStarterPreviewDocument,
  insertStarterMarkdownIntoEditor,
  RICH_MARKDOWN_PAGE_STARTERS
} from './rich-markdown-page-templates'

function createPageEditor(pageTitleMode = true, initialMarkdown = '') {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({
      codec,
      includePlaceholder: true,
      pageTitleMode
    }),
    content: initialMarkdown,
    contentType: 'markdown'
  })
  return { editor, codec }
}

describe('RichMarkdownPageTitle and starter templates', () => {
  it('starts empty with zero synthetic heading bytes and promotes first title input to H1 in one undo step', () => {
    const { editor } = createPageEditor(true)
    try {
      expect(editor.getMarkdown()).toBe('')
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)

      editor.view.dispatch(editor.state.tr.insertText('Q3 Launch', 1, 1))
      expect(editor.state.doc.firstChild?.type.name).toBe('heading')
      expect(editor.state.doc.firstChild?.attrs.level).toBe(1)
      expect(editor.getMarkdown()).toBe('# Q3 Launch')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)

      expect(editor.commands.undo()).toBe(true)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(editor.getMarkdown()).toBe('')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)
    } finally {
      editor.destroy()
    }
  })

  it('inserts Project tracker with table-cell checkboxes without synthetic title bytes and restores empty state on undo', () => {
    const { editor, codec } = createPageEditor(true)
    try {
      const tracker = RICH_MARKDOWN_PAGE_STARTERS.find((item) => item.id === 'project-tracker')!
      expect(insertStarterMarkdownIntoEditor(editor, codec, tracker.markdown)).toBe(true)

      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(false)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(editor.state.doc.firstChild?.content.size).toBe(0)
      expect(editor.state.selection.from).toBe(1)

      let checkboxCount = 0
      editor.state.doc.descendants((node) => {
        if (node.type.name === TABLE_CELL_CHECKBOX_NODE) {
          checkboxCount += 1
        }
      })
      expect(checkboxCount).toBe(7)

      const markdown = editor.getMarkdown()
      expect(markdown.startsWith('## 🔴 Needs immediate attention')).toBe(true)
      expect(markdown).toContain('| [ ] Project brief    | Complete    |')
      expect(markdown).not.toContain('\\[ \\]')

      expect(editor.commands.undo()).toBe(true)
      expect(editor.getMarkdown()).toBe('')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)
    } finally {
      editor.destroy()
    }
  })

  it('preserves a typed H1 title when inserting a starter and isolates template undo from title edits', () => {
    const { editor, codec } = createPageEditor(true)
    try {
      editor.view.dispatch(editor.state.tr.insertText('Launch Plan', 1, 1))
      const weekly = RICH_MARKDOWN_PAGE_STARTERS.find((item) => item.id === 'weekly-update')!
      expect(insertStarterMarkdownIntoEditor(editor, codec, weekly.markdown)).toBe(true)

      expect(editor.getMarkdown()).toContain('# Launch Plan\n\n## ✨ Highlights')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(false)

      expect(editor.commands.undo()).toBe(true)
      expect(editor.getMarkdown()).toBe('# Launch Plan')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)
    } finally {
      editor.destroy()
    }
  })

  it('moves Enter at title end to a single empty body paragraph without stripping mid-heading splits', () => {
    const { editor } = createPageEditor(true)
    try {
      expect(handleRichMarkdownPageTitleEnter(editor)).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.getMarkdown()).toBe('')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)

      // Returning to title end and pressing Enter reuses the empty body paragraph instead of duplicating it.
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)))
      expect(handleRichMarkdownPageTitleEnter(editor)).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)

      // Mid-heading Enter is not intercepted so normal heading splitting works.
      editor.view.dispatch(editor.state.tr.insertText('Hello World', 1, 1))
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 6)))
      expect(handleRichMarkdownPageTitleEnter(editor)).toBe(false)
    } finally {
      editor.destroy()
    }
  })

  it('keeps YAML frontmatter ahead of a typed H1 when building workspace template source', () => {
    const raw = '---\nowner: eng\n---\n\n## Proposal\n\nDetails\n'
    expect(buildWorkspaceTemplateDocumentSource('# Architecture', raw)).toBe(
      '---\nowner: eng\n---\n\n# Architecture\n\n## Proposal\n\nDetails\n'
    )
    expect(buildWorkspaceTemplateDocumentSource('', raw)).toBe(raw)
  })

  it('parses and caches pale hover preview documents through the live Markdown parser for all four starters', () => {
    const { editor } = createPageEditor(true)
    try {
      expect(RICH_MARKDOWN_PAGE_STARTERS.map((item) => item.id)).toEqual([
        'todo',
        'project-tracker',
        'weekly-update',
        'feedback-tracker'
      ])
      for (const starter of RICH_MARKDOWN_PAGE_STARTERS) {
        const preview = getStarterPreviewDocument(editor, starter.id)
        expect(preview?.content?.length).toBeGreaterThan(0)
        expect(getStarterPreviewDocument(editor, starter.id)).toBe(preview)
      }
      const trackerPreview = getStarterPreviewDocument(editor, 'project-tracker')
      const tables = trackerPreview?.content?.filter((node) => node.type === 'table') ?? []
      expect(tables).toHaveLength(2)
      const firstBodyCell = tables[0].content?.[1]?.content?.[0]?.content?.[0]?.content?.[0]
      expect(firstBodyCell?.type).toBe(TABLE_CELL_CHECKBOX_NODE)
      expect(firstBodyCell?.attrs?.checked).toBe(false)
    } finally {
      editor.destroy()
    }
  })
})
