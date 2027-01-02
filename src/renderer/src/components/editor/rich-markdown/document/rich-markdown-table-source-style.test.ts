// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { DOMSerializer } from '@tiptap/pm/model'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { describe, expect, it, vi } from 'vitest'
import { runRichMarkdownContextCommand } from '../commands/rich-markdown-context-command-routing'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import {
  parseTableCellInline,
  TABLE_CELL_CHECKBOX_NODE
} from '../tables/rich-markdown-cell-checkbox'
import { toggleRichMarkdownChecklist } from '../tables/rich-markdown-cell-checkbox-toggle'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'

function createRealEditor(markdown: string, mount = false): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: mount ? document.createElement('div') : null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  return editor
}

function typeIntoEditor(editor: Editor, text: string): void {
  for (const char of text) {
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(char, from, to)
    const handled = editor.view.someProp('handleTextInput', (handle) =>
      handle(editor.view, from, to, char, insert)
    )
    if (!handled) {
      editor.view.dispatch(insert())
    }
  }
}

function collectCellCheckboxes(editor: Editor): { pos: number; checked: boolean }[] {
  const found: { pos: number; checked: boolean }[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === TABLE_CELL_CHECKBOX_NODE) {
      found.push({ pos, checked: Boolean(node.attrs.checked) })
    }
  })
  return found
}

function collectCellPositions(editor: Editor): number[] {
  const positions: number[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'tableCell') {
      positions.push(pos)
    }
  })
  return positions
}

function realRoundTrip(markdown: string): string {
  const editor = createRealEditor(markdown)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

// Mirrors a rich-editor save: the source is parsed, edited in place, and reconciled on save.
function saveAfterEdit(source: string, edit: (markdown: string) => string): string {
  const baseCanonical = realRoundTrip(source)
  const edited = realRoundTrip(edit(source))
  const reconciled = reconcileSerializedMarkdown({
    originalSource: source,
    baseCanonical,
    edited,
    roundTrip: realRoundTrip
  })
  expect(realRoundTrip(reconciled)).toBe(edited)
  return reconciled
}

const COMPACT_TABLE = [
  '# Stock',
  '',
  '| Name | Qty |',
  '| --- | --- |',
  '| apple | 1 |',
  '| kiwi | 2 |',
  '',
  '* tail',
  ''
].join('\n')

describe('rich markdown table source style', () => {
  it('decides padded or compact for each table', () => {
    const compact = '| Name | Qty |\n| --- | --- |\n| apple | 1 |\n| kiwi | 2 |'
    const aligned = '| Fruit | Qty |\n|-------|-----|\n| fig   | 3   |\n| lime  | 4   |'
    const source = `${compact}\n\n* text\n\n${aligned}\n`
    expect(
      saveAfterEdit(source, (md) => md.replace('apple', 'pineapples').replace('| 3   |', '| 30  |'))
    ).toBe(source.replace('apple', 'pineapples').replace('| 3   |', '| 30  |'))
  })

  it('leaves table-like lines inside fenced code alone', () => {
    const fence = '```\n| a  | b  |\n| -- | -- |\n```'
    const source = `${fence}\n\n${COMPACT_TABLE}`
    expect(saveAfterEdit(source, (md) => md.replace('apple', 'pineapples'))).toBe(
      source.replace('apple', 'pineapples')
    )
  })

  it('keeps compact tables without leading pipes compact', () => {
    const table = ['Name | Qty', '--- | ---', 'apple | 1', 'kiwi | 2'].join('\n')
    const source = `${table}\n\n${table.replace('apple', 'fig')}\n\n\`\`\`\na | b\n\`\`\`\n`
    expect(saveAfterEdit(source, (md) => md.replace('apple', 'pine'))).toBe(
      source.replace('apple', 'pine')
    )
  })

  it('keeps tables without spaces around their pipes as they are', () => {
    const table = '|Name|Qty|\n|---|--:|\n|apple|1|\n|kiwi||'
    const source = `${table}\n\n* text\n\n${table.replace('Name', 'Fruit')}\n`
    expect(
      saveAfterEdit(source, (md) => md.replace('|apple|1|', '|pineapples|1|\n|a\\|b|2|'))
    ).toBe(source.replace('|apple|1|', '|pineapples|1|\n|a\\|b|2|'))
  })

  it('keeps a new row of a table without spaces inside its list item', () => {
    const source = '- item\n\n  |A|B|\n  |---|---|\n  |save|w|\n  |load|r|\n'
    expect(saveAfterEdit(source, (md) => md.replace('  |load', '  |||\n  |load'))).toBe(
      source.replace('  |load', '  |||\n  |load')
    )
  })

  it('round-trips leading cell checkboxes and preserves lookalikes, [X], escaped markers, and CRLF', () => {
    const source = [
      '# Tracker',
      '',
      '| Done | Task | Notes |',
      '| --- | --- | --- |',
      '| [ ] | [ ] **Ship** `v1` | [x](https://example.com) and [x][ref] |',
      '| [X] | [x] a \\| b | \\[ \\] literal and `[ ]` code and text [ ] mid |',
      '| [ ]`no-space` | [ ]&nbsp;entity | &#91; &#93; entity |',
      '',
      'Tail paragraph',
      '',
      '[ref]: https://example.com',
      ''
    ].join('\r\n')

    const editor = createRealEditor(source, true)
    try {
      const checkboxes = collectCellCheckboxes(editor)
      expect(checkboxes.map((entry) => entry.checked)).toEqual([false, false, true, true])
      const baseCanonical = editor.getMarkdown()
      expect(baseCanonical).toContain('[ ] **Ship** `v1`')
      expect(baseCanonical).toContain('[x] a \\| b')
      expect(baseCanonical).toContain('\\[ \\] literal')
      expect(baseCanonical).not.toContain('\\[X\\]')

      // Untouched save returns exact original bytes including CRLF and literal [X].
      expect(
        reconcileSerializedMarkdown({
          originalSource: source,
          baseCanonical,
          edited: baseCanonical,
          roundTrip: realRoundTrip
        })
      ).toBe(source)

      // Toggle first checkbox, reconcile, reopen, and undo back to exact original bytes.
      const firstPos = checkboxes[0]!.pos
      editor.view.dispatch(editor.state.tr.setNodeMarkup(firstPos, undefined, { checked: true }))
      const saved = reconcileSerializedMarkdown({
        originalSource: source,
        baseCanonical,
        edited: editor.getMarkdown(),
        roundTrip: realRoundTrip
      })
      expect(saved).toBe(source.replace('| [ ] | [ ] **Ship**', '| [x] | [ ] **Ship**'))

      const reopened = createRealEditor(saved)
      try {
        expect(collectCellCheckboxes(reopened).map((e) => e.checked)).toEqual([
          true,
          false,
          true,
          true
        ])
      } finally {
        reopened.destroy()
      }

      expect(editor.commands.undo()).toBe(true)
      expect(
        reconcileSerializedMarkdown({
          originalSource: source,
          baseCanonical,
          edited: editor.getMarkdown(),
          roundTrip: realRoundTrip
        })
      ).toBe(source)
    } finally {
      editor.destroy()
    }

    expect(saveAfterEdit(source, (md) => md.replace('Tail paragraph', 'Updated tail'))).toBe(
      source.replace('Tail paragraph', 'Updated tail')
    )
  })

  it('supports cell-only standard and Chromium NBSP input rules, Space/click toggle, and read-only guard', () => {
    const editor = createRealEditor(
      '| A | B | C | D | E |\n| --- | --- | --- | --- | --- |\n|  |  |  |  |  |\n',
      true
    )
    try {
      const inputs = ['[] Alpha', '[ ]\u00a0', '[\u00a0]\u00a0', '[x]\u00a0Beta', '[X]\u00a0']
      for (let i = 0; i < inputs.length; i += 1) {
        editor.commands.setTextSelection(collectCellPositions(editor)[i]! + 2)
        typeIntoEditor(editor, inputs[i]!)
      }

      let taskListCount = 0
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'taskList') {
          taskListCount += 1
        }
      })
      expect(taskListCount).toBe(0)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([
        false,
        false,
        false,
        true,
        true
      ])
      expect(editor.state.doc.textContent).not.toContain('\u00a0')
      expect(editor.getMarkdown()).toContain('| [ ] Alpha | [ ] | [ ] | [x] Beta | [x] |')

      // Native checkbox change updates checked state in one undoable step.
      const domInputs = editor.view.dom.querySelectorAll<HTMLInputElement>(
        '.rich-markdown-cell-checkbox input[type="checkbox"]'
      )
      expect(domInputs).toHaveLength(5)
      domInputs[0]!.checked = true
      domInputs[0]!.dispatchEvent(new Event('change', { bubbles: true }))
      expect(collectCellCheckboxes(editor)[0]!.checked).toBe(true)
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor)[0]!.checked).toBe(false)

      // Keyboard Space toggles a NodeSelection checkbox in one undoable step.
      const firstPos = collectCellCheckboxes(editor)[0]!.pos
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, firstPos))
      )
      const spaceHandled = editor.view.someProp('handleKeyDown', (handle) =>
        handle(editor.view, new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
      )
      expect(spaceHandled).toBe(true)
      expect(collectCellCheckboxes(editor)[0]!.checked).toBe(true)
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor)[0]!.checked).toBe(false)

      // Read-only editor rejects both DOM change and Space toggles and restores DOM state.
      editor.setEditable(false)
      domInputs[0]!.checked = true
      domInputs[0]!.dispatchEvent(new Event('change', { bubbles: true }))
      expect(collectCellCheckboxes(editor)[0]!.checked).toBe(false)
      expect(domInputs[0]!.checked).toBe(false)

      const spaceBlocked = editor.view.someProp('handleKeyDown', (handle) =>
        handle(editor.view, new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
      )
      expect(spaceBlocked).toBeFalsy()
      expect(collectCellCheckboxes(editor)[0]!.checked).toBe(false)
    } finally {
      editor.destroy()
    }
  })

  it('preserves checkboxes on table/cell paste and turns misplaced pastes into plain text', () => {
    const editor = createRealEditor(
      '| Done | Task |\n| --- | --- |\n| [ ] | [x] Ship |\n|  |  |\n\nOutside',
      true
    )
    try {
      const serializer = DOMSerializer.fromSchema(editor.state.schema)
      const toHtml = (from: number, to: number): string => {
        const div = document.createElement('div')
        div.appendChild(serializer.serializeFragment(editor.state.doc.slice(from, to).content))
        return div.innerHTML
      }

      const rows: { pos: number; size: number; cells: number[] }[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableRow') {
          const cells: number[] = []
          node.forEach((_c, offset) => cells.push(pos + 1 + offset))
          rows.push({ pos, size: node.nodeSize, cells })
        }
      })

      const rowHtml = toHtml(rows[1]!.pos, rows[1]!.pos + rows[1]!.size)
      expect(rowHtml).toContain('data-type="tableCellCheckbox"')
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, rows[2]!.cells[0]!, rows[2]!.cells[1]!)
        )
      )
      editor.view.pasteHTML(rowHtml)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([
        false,
        true,
        false,
        true
      ])
      expect(editor.getMarkdown()).not.toContain('\\[')

      // Whole-table paste into a fresh editor keeps live checkboxes.
      const tableHtml = toHtml(0, editor.state.doc.firstChild!.nodeSize)
      const target = createRealEditor('', true)
      try {
        target.view.pasteHTML(tableHtml)
        expect(collectCellCheckboxes(target).map((e) => e.checked)).toEqual([
          false,
          true,
          false,
          true
        ])
        expect(target.getMarkdown()).not.toContain('\\[')
      } finally {
        target.destroy()
      }

      // Single-cell paste outside a table turns checkbox into plain text.
      const cellPos = rows[1]!.cells[1]!
      const cellHtml = toHtml(cellPos + 1, cellPos + editor.state.doc.nodeAt(cellPos)!.nodeSize - 1)
      let outsideEnd = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Outside') {
          outsideEnd = pos + node.text.length
        }
      })
      editor.commands.setTextSelection(outsideEnd)
      editor.view.pasteHTML(cellHtml)
      expect(collectCellCheckboxes(editor)).toHaveLength(4)
      expect(editor.state.doc.textContent).toContain('Outside[x] Ship')
    } finally {
      editor.destroy()
    }
  })

  it('preserves marks and normalizes structural moves, <br> hard breaks, and zero-copy ordinary tokens', () => {
    const editor = createRealEditor('| Task |\n| --- |\n| [x] Ship |\n| [ ] Next |\n', true)
    try {
      // Typing before a bolded checkbox converts it to bold text instead of dropping marks.
      const cbPos = collectCellCheckboxes(editor)[0]!.pos
      editor.commands.setTextSelection({ from: cbPos, to: cbPos + 6 })
      editor.commands.setBold()
      editor.commands.insertContentAt(cbPos, 'pre ')
      expect(collectCellCheckboxes(editor)).toHaveLength(1)
      let markerHasBold = false
      editor.state.doc.descendants((node) => {
        if (
          node.isText &&
          node.text?.includes('[x]') &&
          node.marks.some((m) => m.type.name === 'bold')
        ) {
          markerHasBold = true
        }
      })
      expect(markerHasBold).toBe(true)

      // Inserting a paragraph before paragraph 0 shifts the checkbox out of slot 0 -> plain text.
      const secondCellPos = collectCellPositions(editor)[1]!
      editor.view.dispatch(
        editor.state.tr.insert(secondCellPos + 1, editor.state.schema.nodes.paragraph.create())
      )
      expect(collectCellCheckboxes(editor)).toHaveLength(0)
      expect(editor.state.doc.nodeAt(secondCellPos)?.textContent).toContain('[ ]')
    } finally {
      editor.destroy()
    }

    // Raw HTML <br>/<br/> and native hardBreak right after a checkbox round-trip cleanly.
    const breakEditor = createRealEditor(
      '| Task |\n| --- |\n| [x]<br>Ship |\n| [ ]<br/>Next |\n',
      true
    )
    try {
      expect(collectCellCheckboxes(breakEditor).map((e) => e.checked)).toEqual([true, false])
      expect(breakEditor.getMarkdown()).toContain('| [x]<br>Ship  |')
      expect(breakEditor.getMarkdown()).toContain('| [ ]<br/>Next |')
    } finally {
      breakEditor.destroy()
    }
    const nativeBreak = createRealEditor('| Task |\n| --- |\n| [x] Ship |\n', true)
    try {
      const cbPos = collectCellCheckboxes(nativeBreak)[0]!.pos
      nativeBreak.commands.setTextSelection({ from: cbPos + 1, to: cbPos + 2 })
      nativeBreak.commands.setHardBreak()
      const saved = nativeBreak.getMarkdown()
      expect(saved).toContain('| [x]<br>Ship |')
      const reopened = createRealEditor(saved)
      try {
        expect(collectCellCheckboxes(reopened).map((e) => e.checked)).toEqual([true])
        expect(reopened.getMarkdown()).toContain('| [x]<br>Ship |')
      } finally {
        reopened.destroy()
      }
    } finally {
      nativeBreak.destroy()
    }

    // Zero-copy fast path: ordinary cell tokens are forwarded directly with 0 iterator yields.
    let iteratorCalls = 0
    const ordinaryTokens = [
      { type: 'text', raw: 'plain ', text: 'plain ' },
      { type: 'strong', raw: '**a**', text: 'a' }
    ]
    Object.defineProperty(ordinaryTokens, Symbol.iterator, {
      value() {
        iteratorCalls += 1
        return Array.prototype[Symbol.iterator].call(this)
      }
    })
    let forwardedRef: unknown = null
    parseTableCellInline(ordinaryTokens, {
      parseInline: (tokens) => {
        forwardedRef = tokens
        return []
      },
      parseChildren: () => [],
      createTextNode: (text, marks) => ({ type: 'text', text, marks }),
      createNode: (type, attrs, content) => ({ type, attrs, content }),
      applyMark: (mark, content, attrs) => ({ mark, content, attrs })
    })
    expect(iteratorCalls).toBe(0)
    expect(forwardedRef).toBe(ordinaryTokens)
  })

  it('preserves [x] shortcut reference definitions and later tilde fenced code verbatim', () => {
    const source = [
      '| H | B |',
      '| --- | --- |',
      '| [ ] todo | a |',
      '| \\[x] lit | b |',
      '| [x](https://inline.example) | [x][ref] |',
      '| [x]nospace | [x]`code` |',
      '',
      '~~~',
      '[link][x]',
      '~~~',
      '',
      '[link][x]',
      '',
      '[x]: https://example.org',
      '[ref]: https://ref.example',
      ''
    ].join('\r\n')

    const editor = createRealEditor(source, true)
    try {
      const checkboxes = collectCellCheckboxes(editor)
      expect(checkboxes).toHaveLength(1)
      expect(checkboxes[0]!.checked).toBe(false)
      const baseCanonical = editor.getMarkdown()
      expect(baseCanonical).toContain('```\n[link][x]\n```')

      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(checkboxes[0]!.pos, undefined, { checked: true })
      )
      const saved = reconcileSerializedMarkdown({
        originalSource: source,
        baseCanonical,
        edited: editor.getMarkdown(),
        roundTrip: realRoundTrip
      })
      expect(saved).toBe(source.replace('| [ ] todo | a |', '| [x] todo | a |'))
    } finally {
      editor.destroy()
    }

    // Minimal unused [x]: definition and lazy fence cursor with later ~~~ fence stay verbatim.
    const fenceSource =
      '| H |\r\n| --- |\r\n| [x] todo |\r\n\r\n~~~\r\n[link][x]\r\n~~~\r\n\r\n[x]: https://example.org\r\n'
    const fenceCanonical = realRoundTrip(fenceSource)
    expect(fenceCanonical).toContain('[link][x]')
    expect(fenceCanonical).not.toContain('[link](https://example.org)')
    expect(saveAfterEdit(fenceSource, (md) => md.replace('| [x] todo |', '| [ ] todo |'))).toBe(
      fenceSource.replace('| [x] todo |', '| [ ] todo |')
    )

    // Blockquoted pipe table with leading [x] and [x]: definition stays a checkbox on open and reopen.
    const quotedSource = [
      '> | H |',
      '> | --- |',
      '> | [x] todo |',
      '',
      '[x]: https://example.org',
      ''
    ].join('\n')
    const hasLinkMark = (editor: Editor): boolean => {
      let found = false
      editor.state.doc.descendants((node) => {
        if (node.marks.some((mark) => mark.type.name === 'link')) {
          found = true
        }
      })
      return found
    }
    const quotedEditor = createRealEditor(quotedSource)
    try {
      const quotedCheckboxes = collectCellCheckboxes(quotedEditor)
      expect(quotedCheckboxes.map((entry) => entry.checked)).toEqual([true])
      expect(hasLinkMark(quotedEditor)).toBe(false)
      const baseCanonical = quotedEditor.getMarkdown()
      quotedEditor.view.dispatch(
        quotedEditor.state.tr.setNodeMarkup(quotedCheckboxes[0]!.pos, undefined, { checked: false })
      )
      const savedUnchecked = reconcileSerializedMarkdown({
        originalSource: quotedSource,
        baseCanonical,
        edited: quotedEditor.getMarkdown(),
        roundTrip: realRoundTrip
      })
      expect(savedUnchecked).toBe(quotedSource.replace('> | [x] todo |', '> | [ ] todo |'))
      expect(savedUnchecked).toContain('[x]: https://example.org')

      const reopenedUnchecked = createRealEditor(savedUnchecked)
      try {
        const reopenedBoxes = collectCellCheckboxes(reopenedUnchecked)
        expect(reopenedBoxes.map((entry) => entry.checked)).toEqual([false])
        expect(hasLinkMark(reopenedUnchecked)).toBe(false)
        const uncheckedCanonical = reopenedUnchecked.getMarkdown()
        reopenedUnchecked.view.dispatch(
          reopenedUnchecked.state.tr.setNodeMarkup(reopenedBoxes[0]!.pos, undefined, {
            checked: true
          })
        )
        const savedChecked = reconcileSerializedMarkdown({
          originalSource: savedUnchecked,
          baseCanonical: uncheckedCanonical,
          edited: reopenedUnchecked.getMarkdown(),
          roundTrip: realRoundTrip
        })
        expect(savedChecked).toBe(quotedSource)
        const reopenedChecked = createRealEditor(savedChecked)
        try {
          expect(collectCellCheckboxes(reopenedChecked).map((entry) => entry.checked)).toEqual([
            true
          ])
          expect(hasLinkMark(reopenedChecked)).toBe(false)
        } finally {
          reopenedChecked.destroy()
        }
      } finally {
        reopenedUnchecked.destroy()
      }
    } finally {
      quotedEditor.destroy()
    }
  })

  it('toggles single-cell and multi-cell checklists, preserves CellSelection and undo, respects read-only, and falls back outside tables', () => {
    const source = '| A | B |\n| --- | --- |\n| Ship |  |\n| [x] Done | Next |\n\nOutside'
    const editor = createRealEditor(source, true)
    try {
      let shipPos = -1
      let outsidePos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Ship') {
          shipPos = pos
        } else if (node.isText && node.text === 'Outside') {
          outsidePos = pos
        }
      })
      expect(shipPos).toBeGreaterThan(0)
      expect(outsidePos).toBeGreaterThan(0)

      // Single-cell toggle inserts a checkbox, closes history, and toggles back off cleanly.
      editor.commands.setTextSelection(shipPos)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([false, true])
      expect(editor.getMarkdown()).toContain('| [ ] Ship')
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([true])
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([false, true])
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([true])

      // Empty cell TextSelection toggle places the caret after the trailing space and closes
      // history after the toggle so immediate typing undoes separately from the checkbox.
      const emptyCellPos = collectCellPositions(editor)[1]!
      editor.commands.setTextSelection(emptyCellPos + 2)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(editor.state.selection).toBeInstanceOf(TextSelection)
      expect(editor.state.selection.from).toBe(emptyCellPos + 4)
      expect(editor.state.selection.to).toBe(emptyCellPos + 4)

      typeIntoEditor(editor, 'a')
      expect(editor.getMarkdown()).toContain('| [ ] a |')
      expect(editor.commands.undo()).toBe(true)
      expect(editor.getMarkdown()).not.toContain('[ ] a')
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([false, true])
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([true])

      // Single empty-cell CellSelection preserves the mapped CellSelection instead of dropping to a caret.
      editor.view.dispatch(
        closeHistory(
          editor.state.tr.setSelection(
            CellSelection.create(editor.state.doc, emptyCellPos, emptyCellPos)
          )
        )
      )
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(editor.state.selection).toBeInstanceOf(CellSelection)
      expect(editor.state.selection.toJSON()).toEqual({
        type: 'cell',
        anchor: emptyCellPos,
        head: emptyCellPos
      })
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([false, true])
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(editor.state.selection).toBeInstanceOf(CellSelection)
      expect(editor.state.selection.toJSON()).toEqual({
        type: 'cell',
        anchor: emptyCellPos,
        head: emptyCellPos
      })
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([true])

      // Chained focus + toggle on a 2-cell CellSelection emits one edit transaction and draws selection once.
      const cells = collectCellPositions(editor)
      expect(cells).toHaveLength(4)
      editor.view.dispatch(
        closeHistory(
          editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0]!, cells[1]!))
        )
      )
      const twoCellSteps: number[] = []
      const onTwoCellTx = ({ transaction }: { transaction: { steps: readonly unknown[] } }) => {
        twoCellSteps.push(transaction.steps.length)
      }
      const drawCellSpy = vi.spyOn(CellSelection.prototype, 'forEachCell')
      let drawCalls = 0
      editor.on('transaction', onTwoCellTx)
      try {
        expect(toggleRichMarkdownChecklist(editor)).toBe(true)
        drawCalls = drawCellSpy.mock.calls.length
      } finally {
        editor.off('transaction', onTwoCellTx)
        drawCellSpy.mockRestore()
      }
      expect(twoCellSteps).toEqual([1])
      expect(drawCalls).toBe(1)
      expect(editor.state.selection).toBeInstanceOf(CellSelection)
      expect(editor.state.selection.ranges).toHaveLength(2)
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([true])

      // Multi-cell CellSelection bulk insert fills missing cells, preserves existing checked state,
      // keeps CellSelection intact, removes all on second toggle, and restores cleanly on undo.
      editor.view.dispatch(
        closeHistory(
          editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0]!, cells[3]!))
        )
      )
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([
        false,
        false,
        true,
        false
      ])
      expect(editor.state.selection).toBeInstanceOf(CellSelection)
      expect(editor.state.selection.ranges).toHaveLength(4)

      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(0)
      expect(editor.state.selection).toBeInstanceOf(CellSelection)
      expect(editor.state.selection.ranges).toHaveLength(4)

      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([
        false,
        false,
        true,
        false
      ])

      // Read-only via setEditable(false, false) rejects toggling without mutating the doc.
      editor.setEditable(false, false)
      expect(toggleRichMarkdownChecklist(editor)).toBe(false)
      expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([
        false,
        false,
        true,
        false
      ])
      editor.setEditable(true, false)

      // Outside a table, toggleRichMarkdownChecklist falls back to standard taskList toggling in one transaction.
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Outside') {
          outsidePos = pos
        }
      })
      editor.commands.setTextSelection(outsidePos)
      const outsideTxCount: number[] = []
      const onOutsideTx = ({ transaction }: { transaction: { steps: readonly unknown[] } }) => {
        outsideTxCount.push(transaction.steps.length)
      }
      editor.on('transaction', onOutsideTx)
      try {
        expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      } finally {
        editor.off('transaction', onOutsideTx)
      }
      expect(outsideTxCount).toHaveLength(1)
      expect(outsideTxCount[0]).toBeGreaterThan(0)
      expect(editor.getMarkdown()).toContain('- [ ] Outside')
    } finally {
      editor.destroy()
    }
  })

  it('preserves multi-cell CellSelection when context-menu right-clicking anchor cell and moves cursor outside selection', () => {
    const source = '| A | B |\n| --- | --- |\n| Ship | Next |\n| Done | Tail |\n\nOutside'
    const editor = createRealEditor(source, true)
    const noop = () => {}
    try {
      const cells = collectCellPositions(editor)
      expect(cells).toHaveLength(4)

      let shipPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Ship') {
          shipPos = pos
        }
      })
      expect(shipPos).toBeGreaterThan(0)

      // Column-0 CellSelection: anchor = cells[0] ("Ship"), head = cells[2] ("Done").
      // cells[1] ("Next") sits between them in document order but is NOT in the selection.
      editor.view.dispatch(
        editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0]!, cells[2]!))
      )

      const posAtCoordsSpy = vi
        .spyOn(editor.view, 'posAtCoords')
        .mockReturnValue({ pos: shipPos, inside: cells[0]! })
      try {
        runRichMarkdownContextCommand({
          payload: { command: 'task-list', x: 10, y: 10 },
          editor,
          toggleLink: noop,
          pickImage: noop
        })

        expect(editor.state.selection).toBeInstanceOf(CellSelection)
        expect(editor.state.selection.ranges).toHaveLength(2)
        expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([false, false])
        expect(editor.getMarkdown()).toContain('| [ ] Ship | Next |')
        expect(editor.getMarkdown()).toContain('| [ ] Done | Tail |')

        let updatedNextPos = -1
        editor.state.doc.descendants((node, pos) => {
          if (node.isText && node.text === 'Next') {
            updatedNextPos = pos
          }
        })
        expect(updatedNextPos).toBeGreaterThan(0)

        // Right-clicking an unselected cell (even one between anchor and head) moves the cursor there.
        posAtCoordsSpy.mockReturnValue({ pos: updatedNextPos, inside: -1 })
        runRichMarkdownContextCommand({
          payload: { command: 'task-list', x: 50, y: 10 },
          editor,
          toggleLink: noop,
          pickImage: noop
        })

        expect(editor.state.selection).toBeInstanceOf(TextSelection)
        expect(editor.state.selection.$from.parent.textContent).toBe(' Next')
        expect(collectCellCheckboxes(editor).map((e) => e.checked)).toEqual([false, false, false])
        expect(editor.getMarkdown()).toContain('| [ ] Ship | [ ] Next |')
        expect(editor.getMarkdown()).toContain('| [ ] Done | Tail     |')
      } finally {
        posAtCoordsSpy.mockRestore()
      }
    } finally {
      editor.destroy()
    }
  })
})
