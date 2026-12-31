// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { undoDepth } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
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
  canApplyRichMarkdownPageStarter,
  resolveRichMarkdownPageTemplateRoot
} from './RichMarkdownPageStarters'
import {
  buildWorkspaceTemplateDocumentSource,
  getStarterPreviewDocument,
  insertStarterMarkdownIntoEditor,
  RICH_MARKDOWN_PAGE_STARTERS,
  renderStarterPreview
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

  it('retains existing formatted title and caret when a workspace template repeats its H1 text, while still replacing an empty title slot', () => {
    const { editor, codec } = createPageEditor(true)
    try {
      editor.view.dispatch(editor.state.tr.insertText('Q3 Launch', 1, 1))
      const boldMark = editor.schema.marks.bold.create()
      const boldTr = editor.state.tr.addMark(1, 3, boldMark)
      editor.view.dispatch(boldTr.setSelection(TextSelection.create(boldTr.doc, 4)))
      expect(editor.getMarkdown()).toBe('# **Q3** Launch')

      const template = '# Q3 Launch\n\n## Goals\n\n- Ship it'
      expect(insertStarterMarkdownIntoEditor(editor, codec, template, true)).toBe(true)
      expect(editor.getMarkdown()).toBe('# **Q3** Launch\n\n## Goals\n\n- Ship it')
      expect(editor.state.selection.from).toBe(4)

      expect(editor.commands.undo()).toBe(true)
      expect(editor.getMarkdown()).toBe('# **Q3** Launch')
    } finally {
      editor.destroy()
    }

    const emptyPage = createPageEditor(true)
    try {
      const template = '# Template Title\n\n## Goals'
      expect(
        insertStarterMarkdownIntoEditor(emptyPage.editor, emptyPage.codec, template, true)
      ).toBe(true)
      expect(emptyPage.editor.state.doc.firstChild?.type.name).toBe('heading')
      expect(emptyPage.editor.getMarkdown()).toBe('# Template Title\n\n## Goals')
    } finally {
      emptyPage.editor.destroy()
    }
  })

  it('drops leading whitespace when promoting title edits to H1', () => {
    const { editor } = createPageEditor(true)
    try {
      editor.view.dispatch(editor.state.tr.insertText(' ', 1, 1))
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(isEmptyPageBodyForStarters(editor.state.doc, editor.state)).toBe(true)
      expect(editor.getMarkdown()).toBe('')

      editor.view.dispatch(editor.state.tr.insertText('H', 2, 2))
      expect(editor.state.doc.firstChild?.type.name).toBe('heading')
      expect(editor.state.doc.firstChild?.attrs.level).toBe(1)
      expect(editor.state.doc.firstChild?.textContent).toBe('H')
      expect(editor.state.selection.from).toBe(2)

      editor.view.dispatch(editor.state.tr.insertText('i', 2, 2))
      expect(editor.state.doc.firstChild?.textContent).toBe('Hi')
      expect(editor.getMarkdown()).toBe('# Hi')
    } finally {
      editor.destroy()
    }
  })

  it('treats a whitespace-only title as empty when inserting starter and workspace templates', () => {
    const starterPage = createPageEditor(true)
    try {
      starterPage.editor.view.dispatch(starterPage.editor.state.tr.insertText(' ', 1, 1))
      const todo = RICH_MARKDOWN_PAGE_STARTERS.find((item) => item.id === 'todo')!
      expect(
        insertStarterMarkdownIntoEditor(starterPage.editor, starterPage.codec, todo.markdown)
      ).toBe(true)

      expect(starterPage.editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(starterPage.editor.state.doc.firstChild?.content.size).toBe(0)
      expect(starterPage.editor.state.selection.from).toBe(1)
      const markdown = starterPage.editor.getMarkdown()
      expect(markdown.startsWith('## Today')).toBe(true)
      expect(markdown).not.toContain('&#160;')
    } finally {
      starterPage.editor.destroy()
    }

    const workspacePage = createPageEditor(true)
    try {
      workspacePage.editor.view.dispatch(workspacePage.editor.state.tr.insertText(' ', 1, 1))
      const template = '# T\n\n## Notes'
      expect(
        insertStarterMarkdownIntoEditor(workspacePage.editor, workspacePage.codec, template, true)
      ).toBe(true)

      expect(workspacePage.editor.state.doc.firstChild?.type.name).toBe('heading')
      expect(workspacePage.editor.state.doc.firstChild?.attrs.level).toBe(1)
      expect(workspacePage.editor.getMarkdown()).toBe('# T\n\n## Notes')
    } finally {
      workspacePage.editor.destroy()
    }
  })

  it('groups IME title promotion with composed input even when compositionend fires >500ms later', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { editor } = createPageEditor(true)
    try {
      const compTr = editor.state.tr.insertText('日本語タイトル', 1, 1).setMeta('composition', 7)
      editor.view.dispatch(compTr)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(undoDepth(editor.state)).toBe(1)

      vi.advanceTimersByTime(2_000)
      editor.view.dom.dispatchEvent(new Event('compositionend'))
      await Promise.resolve()
      await Promise.resolve()
      expect(editor.state.doc.firstChild?.type.name).toBe('heading')
      expect(editor.state.doc.firstChild?.attrs.level).toBe(1)
      expect(editor.getMarkdown()).toBe('# 日本語タイトル')
      expect(undoDepth(editor.state)).toBe(1)

      expect(editor.commands.undo()).toBe(true)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(editor.getMarkdown()).toBe('')
      expect(undoDepth(editor.state)).toBe(0)
    } finally {
      editor.destroy()
      vi.useRealTimers()
    }
  })

  it('defers IME title promotion until ProseMirror flushes pending DOM mutations at compositionend', async () => {
    const { editor, codec } = createPageEditor(true)
    try {
      const todo = RICH_MARKDOWN_PAGE_STARTERS.find((item) => item.id === 'todo')!
      editor.view.dom.dispatchEvent(new Event('compositionstart'))
      editor.view.dispatch(editor.state.tr.insertText('にほん', 1, 1).setMeta('composition', 1))
      expect(editor.view.composing).toBe(true)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(undoDepth(editor.state)).toBe(1)
      expect(canApplyRichMarkdownPageStarter(editor)).toBe(false)
      expect(insertStarterMarkdownIntoEditor(editor, codec, todo.markdown)).toBe(false)
      expect(editor.state.doc.childCount).toBe(1)
      expect(undoDepth(editor.state)).toBe(1)

      const textNode = editor.view.dom.querySelector('p')?.firstChild
      expect(textNode).toBeTruthy()
      textNode!.nodeValue = '日本語'
      editor.view.dom.dispatchEvent(new Event('compositionend'))

      expect(editor.view.dom.querySelector('p')?.textContent).toBe('日本語')
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(editor.view.composing).toBe(false)
      expect(editor.state.doc.firstChild?.type.name).toBe('heading')
      expect(editor.state.doc.firstChild?.attrs.level).toBe(1)
      expect(editor.getMarkdown()).toBe('# 日本語')
      expect(undoDepth(editor.state)).toBe(1)
      expect(canApplyRichMarkdownPageStarter(editor)).toBe(true)
      expect(insertStarterMarkdownIntoEditor(editor, codec, todo.markdown)).toBe(true)
      expect(editor.getMarkdown()).toContain('# 日本語\n\n## Today')

      expect(editor.commands.undo()).toBe(true)
      expect(editor.getMarkdown()).toBe('# 日本語')
      expect(editor.commands.undo()).toBe(true)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(editor.getMarkdown()).toBe('')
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

  it('keeps YAML frontmatter ahead of a typed H1 and deduplicates matching plain-text template H1s', () => {
    const raw = '---\nowner: eng\n---\n\n## Proposal\n\nDetails\n'
    expect(buildWorkspaceTemplateDocumentSource('# Architecture', raw)).toBe(
      '---\nowner: eng\n---\n\n# Architecture\n\n## Proposal\n\nDetails\n'
    )
    expect(buildWorkspaceTemplateDocumentSource('', raw)).toBe(raw)

    const withExpandedTitle = '---\nowner: eng\n---\n\n# Q3 Launch\n\n## Goals\n'
    expect(buildWorkspaceTemplateDocumentSource('# **Q3** Launch', withExpandedTitle)).toBe(
      '---\nowner: eng\n---\n\n# **Q3** Launch\n\n## Goals\n'
    )

    const withDifferentTitle = '---\nowner: eng\n---\n\n# Other Title\n\n## Goals\n'
    expect(buildWorkspaceTemplateDocumentSource('# **Q3** Launch', withDifferentTitle)).toBe(
      '---\nowner: eng\n---\n\n# **Q3** Launch\n\n# Other Title\n\n## Goals\n'
    )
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

  it('reveals each preview bullet and checkbox with the first word of its line, never before it', () => {
    const { editor } = createPageEditor(true)
    const delays = (id: 'todo' | 'project-tracker' | 'weekly-update', selector: string) =>
      [...renderStarterPreview(editor, id).querySelectorAll<HTMLElement>(selector)].map((el) => [
        el.style.animationDelay,
        el.closest('li, p')?.querySelector<HTMLElement>('.rich-markdown-page-starter-word')?.style
          .animationDelay
      ])
    try {
      expect(delays('weekly-update', 'li')).toEqual([
        ['36ms', '36ms'],
        ['126ms', '126ms'],
        ['270ms', '270ms'],
        ['396ms', '396ms']
      ])
      const todo = ['54ms', '108ms', '162ms', '270ms', '324ms', '378ms'].map((ms) => [ms, ms])
      expect(delays('todo', 'li')).toEqual(todo)
      expect(delays('todo', 'li > label')).toEqual(todo)
      const cells = delays('project-tracker', '.rich-markdown-cell-checkbox')
      expect(cells).toHaveLength(7)
      expect(cells.every(([box, word]) => box && box !== '0ms' && box === word)).toBe(true)
    } finally {
      editor.destroy()
    }
  })

  it('previews a starter only after its hover fill ends, never after an early leave, and writes only on click', () => {
    const { editor, codec } = createPageEditor(true)
    const { container } = render(
      createElement(RichMarkdownPageStarters, {
        editor,
        codec,
        visible: true,
        owner: { fileId: 'f', filePath: 'untitled.md', worktreeId: 'w', worktreeRoot: null },
        flushPendingSerialization: () => true
      })
    )
    const button = (id: string) => container.querySelector(`[data-page-starter="${id}"]`)!
    const state = () => [
      container
        .querySelector('[data-page-starter-preview]')
        ?.getAttribute('data-page-starter-preview'),
      container.querySelector('[data-preview="fill"]')?.getAttribute('data-page-starter')
    ]
    try {
      fireEvent.mouseEnter(button('todo'))
      expect(state()).toEqual([undefined, 'todo'])
      fireEvent.mouseLeave(button('todo'))
      fireEvent.animationEnd(button('todo'))
      expect(state()).toEqual([undefined, undefined])

      fireEvent.mouseEnter(button('todo'))
      fireEvent.animationEnd(button('todo'))
      expect(state()).toEqual(['todo', undefined])
      fireEvent.mouseLeave(button('todo'), { relatedTarget: button('todo').parentElement })
      fireEvent.mouseEnter(button('weekly-update'))
      expect(state()).toEqual(['weekly-update', undefined])
      fireEvent.mouseLeave(button('todo').parentElement!)
      expect(state()).toEqual([undefined, undefined])

      fireEvent.focus(button('feedback-tracker'))
      expect(state()).toEqual(['feedback-tracker', undefined])
      expect(editor.getMarkdown()).toBe('')
      fireEvent.click(button('todo'))
      expect(editor.getMarkdown()).toContain('- [ ] Run propulsion test')
    } finally {
      cleanup()
      editor.destroy()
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
