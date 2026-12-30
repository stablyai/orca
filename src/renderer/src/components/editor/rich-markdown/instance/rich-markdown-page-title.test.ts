// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { TABLE_CELL_CHECKBOX_NODE } from '../tables/rich-markdown-cell-checkbox'
import {
  handleRichMarkdownPageTitleEnter,
  isEmptyPageBodyForStarters
} from '../schema/rich-markdown-placeholder'
import {
  RichMarkdownPageStarters,
  resolveRichMarkdownPageTemplateRoot
} from './RichMarkdownPageStarters'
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
      expect(markdown).toContain('| Task                     | Owner       | Status      |')
      expect(markdown).toContain('| [ ] Confirm scope        | Product     | Done        |')
      expect(markdown).toContain('| [ ] Prepare launch notes | Marketing   | Next        |')
      expect(markdown).not.toContain('\\[ \\]')

      // Re-parsing the serialized Markdown keeps both tables intact (2-col Milestones + 3-col Tasks).
      const reparsed = createPageEditor(false, markdown)
      try {
        const reparsedTables: string[][][] = []
        reparsed.editor.state.doc.descendants((node) => {
          if (node.type.name === 'table') {
            const rows: string[][] = []
            node.forEach((row) => {
              const cells: string[] = []
              row.forEach((cell) => cells.push(cell.textContent.trim()))
              rows.push(cells)
            })
            reparsedTables.push(rows)
            return false
          }
          return true
        })
        expect(reparsedTables).toHaveLength(2)
        expect(reparsedTables[1][0]).toEqual(['Task', 'Owner', 'Status'])
        expect(reparsedTables[1][1]).toEqual(['Confirm scope', 'Product', 'Done'])
        expect(reparsedTables[1][4]).toEqual(['Prepare launch notes', 'Marketing', 'Next'])
        expect(reparsed.editor.getMarkdown()).toBe(markdown)
      } finally {
        reparsed.editor.destroy()
      }

      expect(editor.commands.undo()).toBe(true)
      expect(editor.getMarkdown()).toBe('')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)
    } finally {
      editor.destroy()
    }
  })

  it('inserts Feedback tracker with a 3-column Feedback register table that round-trips cleanly', () => {
    const { editor, codec } = createPageEditor(true)
    try {
      const feedback = RICH_MARKDOWN_PAGE_STARTERS.find((item) => item.id === 'feedback-tracker')!
      expect(insertStarterMarkdownIntoEditor(editor, codec, feedback.markdown)).toBe(true)

      const markdown = editor.getMarkdown()
      expect(markdown).toContain('| Theme      | Source         | Next step                 |')
      expect(markdown).toContain('| Onboarding | Research notes | Review the first-run flow |')
      expect(markdown).toContain('| Sharing    | Support email  | Clarify confirmation copy |')

      const reparsed = createPageEditor(false, markdown)
      try {
        const rows: string[][] = []
        reparsed.editor.state.doc.descendants((node) => {
          if (node.type.name === 'table') {
            node.forEach((row) => {
              const cells: string[] = []
              row.forEach((cell) => cells.push(cell.textContent.trim()))
              rows.push(cells)
            })
            return false
          }
          return true
        })
        expect(rows).toEqual([
          ['Theme', 'Source', 'Next step'],
          ['Onboarding', 'Research notes', 'Review the first-run flow'],
          ['Navigation', 'Team channel', 'Group related resources'],
          ['Sharing', 'Support email', 'Clarify confirmation copy']
        ])
        expect(reparsed.editor.getMarkdown()).toBe(markdown)
      } finally {
        reparsed.editor.destroy()
      }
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
      expect(tables[1].content?.[0]?.content).toHaveLength(3)
      const firstBodyCell = tables[0].content?.[1]?.content?.[0]?.content?.[0]?.content?.[0]
      expect(firstBodyCell?.type).toBe(TABLE_CELL_CHECKBOX_NODE)
      expect(firstBodyCell?.attrs?.checked).toBe(false)
    } finally {
      editor.destroy()
    }
  })

  it('clears starter preview when typing in the title or when the starter row hides and reappears on undo', () => {
    const prevActEnv: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    const { editor, codec } = createPageEditor(true)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const owner = {
      fileId: 'file-1',
      filePath: '',
      worktreeId: 'wt-1',
      worktreeRoot: null
    }
    try {
      act(() => {
        root.render(
          React.createElement(RichMarkdownPageStarters, {
            editor,
            codec,
            owner,
            flushPendingSerialization: () => false
          })
        )
      })

      const weeklyBtn = () =>
        host.querySelector<HTMLButtonElement>('[data-page-starter="weekly-update"]')
      const previewEl = () => host.querySelector('[data-page-starter-preview]')

      // Hover Weekly update -> typing in the title clears any resting-pointer preview.
      act(() => {
        weeklyBtn()?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(previewEl()?.getAttribute('data-page-starter-preview')).toBe('weekly-update')

      act(() => {
        editor.view.dispatch(editor.state.tr.insertText('Q', 1, 1))
      })
      expect(host.querySelector('[data-rich-markdown-page-starters]')).not.toBeNull()
      expect(previewEl()).toBeNull()

      // Hover Weekly update -> add body text (hides row) -> Undo must NOT bring back a stale preview.
      act(() => {
        weeklyBtn()?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(previewEl()?.getAttribute('data-page-starter-preview')).toBe('weekly-update')

      act(() => {
        const bodyPos = editor.state.doc.firstChild!.nodeSize + 1
        editor.view.dispatch(editor.state.tr.insertText('Body text', bodyPos, bodyPos))
      })
      expect(host.querySelector('[data-rich-markdown-page-starters]')).toBeNull()
      expect(previewEl()).toBeNull()

      act(() => {
        expect(editor.commands.undo()).toBe(true)
      })
      expect(host.querySelector('[data-rich-markdown-page-starters]')).not.toBeNull()
      expect(previewEl()).toBeNull()

      // Hiding the starter row via visible=false also clears preview even without a doc edit.
      act(() => {
        weeklyBtn()?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(previewEl()?.getAttribute('data-page-starter-preview')).toBe('weekly-update')
      act(() => {
        root.render(
          React.createElement(RichMarkdownPageStarters, {
            editor,
            codec,
            visible: false,
            owner,
            flushPendingSerialization: () => false
          })
        )
      })
      expect(host.querySelector('[data-rich-markdown-page-starters]')).toBeNull()
      act(() => {
        root.render(
          React.createElement(RichMarkdownPageStarters, {
            editor,
            codec,
            visible: true,
            owner,
            flushPendingSerialization: () => false
          })
        )
      })
      expect(host.querySelector('[data-rich-markdown-page-starters]')).not.toBeNull()
      expect(previewEl()).toBeNull()
    } finally {
      act(() => {
        root.unmount()
      })
      host.remove()
      editor.destroy()
      Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', prevActEnv)
    }
  })

  it('resolves template root for floating workspaces via getUntitledFileRoot when worktreeRoot is null', () => {
    expect(
      resolveRichMarkdownPageTemplateRoot({
        filePath: '/home/dev/.local/share/orca/floating/untitled.md',
        relativePath: 'untitled.md',
        worktreeRoot: null
      })
    ).toBe('/home/dev/.local/share/orca/floating')

    expect(
      resolveRichMarkdownPageTemplateRoot({
        filePath: 'C:\\Users\\dev\\AppData\\Roaming\\orca\\floating\\untitled-2.md',
        relativePath: 'untitled-2.md',
        worktreeRoot: null
      })
    ).toBe('C:\\Users\\dev\\AppData\\Roaming\\orca\\floating')

    expect(
      resolveRichMarkdownPageTemplateRoot({
        filePath: `/tmp/${FLOATING_TERMINAL_WORKTREE_ID}/sub/untitled.md`,
        relativePath: 'sub/untitled.md',
        worktreeRoot: null
      })
    ).toBe(`/tmp/${FLOATING_TERMINAL_WORKTREE_ID}`)

    expect(
      resolveRichMarkdownPageTemplateRoot({
        filePath: '/repo/worktree/untitled.md',
        relativePath: 'untitled.md',
        worktreeRoot: '/repo/worktree'
      })
    ).toBe('/repo/worktree')

    expect(
      resolveRichMarkdownPageTemplateRoot({
        filePath: '',
        relativePath: '',
        worktreeRoot: null
      })
    ).toBeNull()
  })
})
