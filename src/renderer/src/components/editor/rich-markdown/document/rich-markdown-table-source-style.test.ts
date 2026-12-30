// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { DOMSerializer } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { describe, expect, it } from 'vitest'
import { slashCommands } from '../commands/rich-markdown-slash-command-catalog'
import {
  isRichMarkdownBlockInsertDisabled,
  isSelectionInTable,
  type SlashCommandId
} from '../commands/rich-markdown-slash-command-primitives'
import { runSlashCommand } from '../commands/rich-markdown-slash-commands'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import {
  parseTableCellInline,
  TABLE_CELL_CHECKBOX_NODE,
  toggleRichMarkdownChecklist
} from '../tables/rich-markdown-cell-checkbox'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from './rich-markdown-source-reconcile'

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

function realRoundTrip(markdown: string): string {
  const editor = createRealEditor(markdown)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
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

  it('round-trips leading table cell checkboxes and preserves lookalikes, links, code, pipes and CRLF', () => {
    const source = [
      '# Tracker',
      '',
      '| Done | Task | Notes |',
      '| --- | --- | --- |',
      '| [ ] | [ ] **Ship** `v1` | [x](https://example.com) and [x][ref] |',
      '| [x] | [x] a \\| b | \\[ \\] literal and `[ ]` code and text [ ] mid |',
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
      // Canonical serialization writes literal [ ] / [x] (never escaped \[ \]) for real checkboxes,
      // while preserving escaped \[ \] lookalikes as escaped text.
      expect(baseCanonical).toContain('[ ] **Ship** `v1`')
      expect(baseCanonical).toContain('[x] a \\| b')
      expect(baseCanonical).toContain('\\[ \\] literal')

      // No edit returns the exact original bytes (including CRLF and untouched syntax).
      expect(
        reconcileSerializedMarkdown({
          originalSource: source,
          baseCanonical,
          edited: baseCanonical,
          roundTrip: realRoundTrip
        })
      ).toBe(source)

      // Toggle the first checkbox, reconcile, reopen, and verify state + CRLF + untouched rows.
      const firstCheckbox = checkboxes[0]!
      editor.commands.command(({ tr, dispatch }) => {
        const node = tr.doc.nodeAt(firstCheckbox.pos)
        if (!node) {
          return false
        }
        tr.setNodeMarkup(firstCheckbox.pos, undefined, { ...node.attrs, checked: true })
        dispatch?.(tr)
        return true
      })
      const toggledCanonical = editor.getMarkdown()
      const savedAfterToggle = reconcileSerializedMarkdown({
        originalSource: source,
        baseCanonical,
        edited: toggledCanonical,
        roundTrip: realRoundTrip
      })
      expect(savedAfterToggle).toBe(source.replace('| [ ] | [ ] **Ship**', '| [x] | [ ] **Ship**'))

      const reopened = createRealEditor(savedAfterToggle)
      try {
        expect(collectCellCheckboxes(reopened).map((entry) => entry.checked)).toEqual([
          true,
          false,
          true,
          true
        ])
      } finally {
        reopened.destroy()
      }

      // Undo returns to the exact original bytes.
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

    // Editing an unrelated paragraph leaves the table (including CRLF, pipes, lookalikes) untouched.
    expect(saveAfterEdit(source, (md) => md.replace('Tail paragraph', 'Updated tail'))).toBe(
      source.replace('Tail paragraph', 'Updated tail')
    )
  })

  it('toggles cell checkboxes without duplicates and turns misplaced markers into plain text', () => {
    const source = '| Task | Owner |\n| --- | --- |\n| Ship | Ana |\n\nOutside'
    const editor = createRealEditor(source, true)
    try {
      // Place selection inside the "Ship" table cell and toggle checkbox on and off.
      let shipPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Ship') {
          shipPos = pos
        }
      })
      expect(shipPos).toBeGreaterThan(0)
      editor.commands.setTextSelection(shipPos)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(1)
      expect(editor.getMarkdown()).toContain('[ ] Ship')

      // Typing text before a cell checkbox turns the misplaced checkbox node into plain text.
      const checkboxPos = collectCellCheckboxes(editor)[0]!.pos
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.commands.insertContentAt(checkboxPos, 'pre ')
      expect(collectCellCheckboxes(editor)).toHaveLength(0)
      expect(editor.state.doc.textContent).toContain('pre [ ] Ship')

      // Undo restores the checkbox, and toggling again removes it cleanly.
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(1)
      editor.commands.setTextSelection(checkboxPos + 2)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(0)
      expect(editor.getMarkdown()).not.toContain('[ ]')

      // Outside a table, the shared command preserves ordinary taskList toggling.
      let outsidePos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Outside') {
          outsidePos = pos
        }
      })
      editor.commands.setTextSelection(outsidePos)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(editor.getMarkdown()).toContain('- [ ] Outside')
    } finally {
      editor.destroy()
    }
  })

  it('supports cell-only input rules and native checkbox toggle with read-only guard', () => {
    const editor = createRealEditor('| A | B |\n| --- | --- |\n|  |  |\n\n', true)
    try {
      // Type `[] ` in first body cell and `[x] ` in second body cell via input rules.
      const cellParagraphStarts: number[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell') {
          cellParagraphStarts.push(pos + 2)
        }
      })
      expect(cellParagraphStarts).toHaveLength(2)
      editor.commands.setTextSelection(cellParagraphStarts[0]!)
      typeIntoEditor(editor, '[] Alpha')
      const updatedStarts: number[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell') {
          updatedStarts.push(pos + 2)
        }
      })
      editor.commands.setTextSelection(updatedStarts[1]!)
      typeIntoEditor(editor, '[x] Beta')
      expect(editor.getMarkdown()).toContain('| [ ] Alpha | [x] Beta |')

      // Native checkbox change updates checked state in one undoable step.
      const inputs = editor.view.dom.querySelectorAll<HTMLInputElement>(
        '.rich-markdown-cell-checkbox input[type="checkbox"]'
      )
      expect(inputs).toHaveLength(2)
      expect(inputs[0]!.checked).toBe(false)
      inputs[0]!.checked = true
      inputs[0]!.dispatchEvent(new Event('change', { bubbles: true }))
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([true, true])
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([false, true])

      // Keyboard Space toggles a selected checkbox node in one undoable step.
      const firstCheckboxPos = collectCellCheckboxes(editor)[0]!.pos
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, firstCheckboxPos))
      )
      const spaceHandled = editor.view.someProp('handleKeyDown', (handle) =>
        handle(editor.view, new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
      )
      expect(spaceHandled).toBe(true)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([true, true])
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([false, true])

      // Read-only editor rejects checkbox toggles and restores DOM checked state.
      editor.setEditable(false)
      inputs[0]!.checked = true
      inputs[0]!.dispatchEvent(new Event('change', { bubbles: true }))
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([false, true])
      expect(inputs[0]!.checked).toBe(false)
    } finally {
      editor.destroy()
    }
  })

  it('preserves live checkboxes when pasting inside table cells and turns misplaced pastes into text', () => {
    const source = '| Done | Task |\n| --- | --- |\n| [ ] | [x] Ship |\n|  |  |\n\nOutside'
    const editor = createRealEditor(source, true)
    try {
      const serializer = DOMSerializer.fromSchema(editor.state.schema)
      const serializeSliceToHtml = (from: number, to: number): string => {
        const container = document.createElement('div')
        container.appendChild(
          serializer.serializeFragment(editor.state.doc.slice(from, to).content)
        )
        return container.innerHTML
      }

      const rows: { pos: number; size: number; cells: number[] }[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableRow') {
          const cells: number[] = []
          node.forEach((_child, offset) => {
            cells.push(pos + 1 + offset)
          })
          rows.push({ pos, size: node.nodeSize, cells })
        }
      })
      expect(rows).toHaveLength(3)

      // Copy the first body row and paste it over the empty second body row.
      const bodyRow1 = rows[1]!
      const bodyRow2 = rows[2]!
      const rowHtml = serializeSliceToHtml(bodyRow1.pos, bodyRow1.pos + bodyRow1.size)
      expect(rowHtml).toContain('data-type="tableCellCheckbox"')

      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, bodyRow2.cells[0]!, bodyRow2.cells[1]!)
        )
      )
      editor.view.pasteHTML(rowHtml)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([
        false,
        true,
        false,
        true
      ])
      const afterRowPaste = editor.getMarkdown()
      expect(afterRowPaste).not.toContain('\\[')
      expect(afterRowPaste.match(/\| \[ \]\s+\| \[x\] Ship\s+\|/g)).toHaveLength(2)

      // Pasting the whole table into a fresh editor preserves live checkboxes and saves unescaped.
      const tableNode = editor.state.doc.firstChild!
      const tableHtml = serializeSliceToHtml(0, tableNode.nodeSize)
      const target = createRealEditor('', true)
      try {
        target.view.pasteHTML(tableHtml)
        expect(collectCellCheckboxes(target).map((entry) => entry.checked)).toEqual([
          false,
          true,
          false,
          true
        ])
        expect(target.getMarkdown()).not.toContain('\\[')
        expect(target.getMarkdown()).toContain('| [ ]  | [x] Ship |')
      } finally {
        target.destroy()
      }

      // Pasting a checkbox cell snippet into an empty cell preserves the live checkbox,
      // while pasting it after existing text or outside a table turns it into plain text.
      const checkedCellPos = bodyRow1.cells[1]!
      const checkedCell = editor.state.doc.nodeAt(checkedCellPos)!
      const cellHtml = serializeSliceToHtml(
        checkedCellPos + 1,
        checkedCellPos + checkedCell.nodeSize - 1
      )
      const singleCellEditor = createRealEditor('| Task |\n| --- |\n|  |\n', true)
      try {
        let emptyCellStart = -1
        singleCellEditor.state.doc.descendants((node, pos) => {
          if (emptyCellStart === -1 && node.type.name === 'tableCell') {
            emptyCellStart = pos + 2
          }
        })
        singleCellEditor.commands.setTextSelection(emptyCellStart)
        singleCellEditor.view.pasteHTML(cellHtml)
        expect(collectCellCheckboxes(singleCellEditor).map((entry) => entry.checked)).toEqual([
          true
        ])
        expect(singleCellEditor.getMarkdown()).toContain('| [x] Ship |')
        expect(singleCellEditor.getMarkdown()).not.toContain('\\[')
      } finally {
        singleCellEditor.destroy()
      }

      let outsidePos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Outside') {
          outsidePos = pos + node.text.length
        }
      })
      expect(outsidePos).toBeGreaterThan(0)
      editor.commands.setTextSelection(outsidePos)
      editor.view.pasteHTML(cellHtml)
      expect(collectCellCheckboxes(editor)).toHaveLength(4)
      expect(editor.state.doc.textContent).toContain('Outside[x] Ship')
    } finally {
      editor.destroy()
    }
  })

  it('recognizes uppercase [X] checkboxes while preserving untouched source bytes', () => {
    const source = '| Done | Task |\n| --- | --- |\n| [X] | [X] Done |\n| [ ] | Todo |\n\nNote\n'
    const editor = createRealEditor(source, true)
    try {
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([
        true,
        true,
        false
      ])
      const baseCanonical = editor.getMarkdown()
      expect(baseCanonical).not.toContain('\\[X\\]')

      // Untouched source keeps literal [X] bytes.
      expect(
        reconcileSerializedMarkdown({
          originalSource: source,
          baseCanonical,
          edited: baseCanonical,
          roundTrip: realRoundTrip
        })
      ).toBe(source)
    } finally {
      editor.destroy()
    }

    // Editing an unrelated paragraph preserves literal [X] bytes in the table.
    expect(saveAfterEdit(source, (md) => md.replace('Note', 'Updated'))).toBe(
      source.replace('Note', 'Updated')
    )

    // Uppercase [X] input rule creates a checked cell checkbox.
    const inputEditor = createRealEditor('| A | B |\n| --- | --- |\n|  |  |\n', true)
    try {
      let firstCellStart = -1
      inputEditor.state.doc.descendants((node, pos) => {
        if (firstCellStart === -1 && node.type.name === 'tableCell') {
          firstCellStart = pos + 2
        }
      })
      inputEditor.commands.setTextSelection(firstCellStart)
      typeIntoEditor(inputEditor, '[X] Done')
      expect(collectCellCheckboxes(inputEditor).map((entry) => entry.checked)).toEqual([true])
      expect(inputEditor.getMarkdown()).toContain('| [x] Done |')
    } finally {
      inputEditor.destroy()
    }
  })

  it('disables and no-ops table and block inserts inside a table cell without losing text', () => {
    const source = '| Done | Task |\n| --- | --- |\n| [ ] | [x] Ship |\n\nOutside'
    const editor = createRealEditor(source, true)
    try {
      let shipEnd = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes('Ship')) {
          shipEnd = pos + node.text.length
        }
      })
      expect(shipEnd).toBeGreaterThan(0)
      editor.commands.setTextSelection(shipEnd)

      const disallowedIds: SlashCommandId[] = [
        'table',
        'code-block',
        'math-block',
        'divider',
        'heading-1',
        'heading-2',
        'heading-3',
        'heading-4',
        'heading-5',
        'toggle-text',
        'mermaid',
        'toggle-h1'
      ]
      for (const id of disallowedIds) {
        expect(isRichMarkdownBlockInsertDisabled(editor, id)).toBe(true)
        const command = slashCommands.find((entry) => entry.id === id)
        expect(command).toBeDefined()
        command!.run(editor)
        runSlashCommand(editor, { from: shipEnd, to: shipEnd }, command!)
      }
      expect(isRichMarkdownBlockInsertDisabled(editor, 'task-list')).toBe(false)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'inline-math')).toBe(false)

      // Typing after attempted Table/block/heading inserts stays inside the cell and survives save.
      typeIntoEditor(editor, ' NESTEDTEXT')
      let tableCount = 0
      let forbiddenBlockCount = 0
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'table') {
          tableCount += 1
        }
        if (
          node.type.name === 'codeBlock' ||
          node.type.name === 'horizontalRule' ||
          node.type.name === 'details' ||
          node.type.name === 'blockMath' ||
          node.type.name === 'heading'
        ) {
          forbiddenBlockCount += 1
        }
      })
      expect(tableCount).toBe(1)
      expect(forbiddenBlockCount).toBe(0)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([false, true])
      expect(editor.getMarkdown()).toContain('| [ ]  | [x] Ship NESTEDTEXT |')

      // Outside a table, Table, heading, and block inserts are re-enabled.
      let outsidePos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Outside') {
          outsidePos = pos
        }
      })
      editor.commands.setTextSelection(outsidePos)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'table')).toBe(false)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'heading-4')).toBe(false)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'heading-5')).toBe(false)
    } finally {
      editor.destroy()
    }
  })

  it('matches Chromium NBSP trailing spaces in empty table cells without inserting taskList', () => {
    const editor = createRealEditor(
      '| A | B | C | D | E |\n| --- | --- | --- | --- | --- |\n|  |  |  |  |  |\n',
      true
    )
    try {
      const inputs = ['[ ]\u00a0', '[\u00a0]\u00a0', '[x]\u00a0', '[]\u00a0', '[X]\u00a0']
      for (let index = 0; index < inputs.length; index += 1) {
        const cellStarts: number[] = []
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === 'tableCell') {
            cellStarts.push(pos + 2)
          }
        })
        editor.commands.setTextSelection(cellStarts[index]!)
        typeIntoEditor(editor, inputs[index]!)
      }

      let taskListCount = 0
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'taskList') {
          taskListCount += 1
        }
      })
      expect(taskListCount).toBe(0)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([
        false,
        false,
        true,
        false,
        true
      ])
      expect(editor.state.doc.textContent).not.toContain('\u00a0')
      expect(editor.getMarkdown()).toContain('| [ ] | [ ] | [x] | [ ] | [x] |')
    } finally {
      editor.destroy()
    }
  })

  it('preserves marks on misplaced checkboxes and round-trips checkboxes before <br> hard breaks', () => {
    const markEditor = createRealEditor('| Task |\n| --- |\n| [x] Ship |\n', true)
    try {
      const checkboxPos = collectCellCheckboxes(markEditor)[0]!.pos
      markEditor.commands.setTextSelection({ from: checkboxPos, to: checkboxPos + 6 })
      markEditor.commands.setBold()
      markEditor.commands.insertContentAt(checkboxPos, 'pre ')
      expect(collectCellCheckboxes(markEditor)).toHaveLength(0)

      let markerHasBold = false
      markEditor.state.doc.descendants((node) => {
        if (
          node.isText &&
          node.text?.includes('[x]') &&
          node.marks.some((m) => m.type.name === 'bold')
        ) {
          markerHasBold = true
        }
      })
      expect(markerHasBold).toBe(true)
    } finally {
      markEditor.destroy()
    }

    const breakSource = '| Task |\n| --- |\n| [x]<br>Ship |\n| [ ]<br/>Next |\n'
    const breakEditor = createRealEditor(breakSource, true)
    try {
      expect(collectCellCheckboxes(breakEditor).map((entry) => entry.checked)).toEqual([
        true,
        false
      ])
      expect(breakEditor.getMarkdown()).toContain('| [x]<br>Ship  |')
      expect(breakEditor.getMarkdown()).toContain('| [ ]<br/>Next |')

      // Native ProseMirror hardBreak right after a checkbox also serializes and reopens cleanly.
      const nativeEditor = createRealEditor('| Task |\n| --- |\n| [x] Ship |\n', true)
      try {
        const cbPos = collectCellCheckboxes(nativeEditor)[0]!.pos
        nativeEditor.commands.setTextSelection({ from: cbPos + 1, to: cbPos + 2 })
        nativeEditor.commands.setHardBreak()
        const saved = nativeEditor.getMarkdown()
        expect(saved).toContain('| [x]<br>Ship |')
        const reopened = createRealEditor(saved)
        try {
          expect(collectCellCheckboxes(reopened).map((entry) => entry.checked)).toEqual([true])
          expect(reopened.getMarkdown()).toContain('| [x]<br>Ship |')
        } finally {
          reopened.destroy()
        }
      } finally {
        nativeEditor.destroy()
      }
    } finally {
      breakEditor.destroy()
    }
  })

  it('preserves [x] shortcut reference definitions and untouched CRLF rows when toggling a checkbox', () => {
    const source = [
      '| H | B |',
      '| --- | --- |',
      '| [ ] todo | a |',
      '| \\[x] lit | b |',
      '| [x](https://inline.example) | [x][ref] |',
      '| [x]nospace | [x]`code` |',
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
      const firstCheckbox = checkboxes[0]!
      editor.commands.command(({ tr, dispatch }) => {
        const node = tr.doc.nodeAt(firstCheckbox.pos)
        if (!node) {
          return false
        }
        tr.setNodeMarkup(firstCheckbox.pos, undefined, { ...node.attrs, checked: true })
        dispatch?.(tr)
        return true
      })

      const edited = editor.getMarkdown()
      const expectedSaved = source.replace('| [ ] todo | a |', '| [x] todo | a |')
      expect(realRoundTrip(expectedSaved)).toBe(edited)
      const saved = reconcileSerializedMarkdown({
        originalSource: source,
        baseCanonical,
        edited,
        roundTrip: realRoundTrip
      })
      expect(saved).toBe(expectedSaved)

      const reopened = createRealEditor(saved)
      try {
        expect(collectCellCheckboxes(reopened).map((entry) => entry.checked)).toEqual([true])
      } finally {
        reopened.destroy()
      }
    } finally {
      editor.destroy()
    }

    // Minimal repro where [x]: https://example.org is otherwise unused also preserves all untouched bytes.
    const minimalSource = [
      '| H | B |',
      '| --- | --- |',
      '| [ ] todo | a |',
      '| \\[x] lit | b |',
      '',
      '[x]: https://example.org',
      ''
    ].join('\r\n')
    expect(saveAfterEdit(minimalSource, (md) => md.replace('| [ ] todo |', '| [x] todo |'))).toBe(
      minimalSource.replace('| [ ] todo |', '| [x] todo |')
    )

    // Lazy table scanning uses an independent fence cursor so later fenced code stays verbatim.
    const laterFenceSource =
      '| H |\r\n| --- |\r\n| [x] todo |\r\n\r\n~~~\r\n[link][x]\r\n~~~\r\n\r\n[x]: https://example.org\r\n'
    const fenceEditor = createRealEditor(laterFenceSource, true)
    try {
      expect(collectCellCheckboxes(fenceEditor).map((entry) => entry.checked)).toEqual([true])
      const canonical = fenceEditor.getMarkdown()
      expect(canonical).toContain('[link][x]')
      expect(canonical).not.toContain('[link](https://example.org)')
      expect(
        reconcileSerializedMarkdown({
          originalSource: laterFenceSource,
          baseCanonical: canonical,
          edited: canonical,
          roundTrip: realRoundTrip
        })
      ).toBe(laterFenceSource)
    } finally {
      fenceEditor.destroy()
    }
    expect(
      saveAfterEdit(laterFenceSource, (md) => md.replace('| [x] todo |', '| [ ] todo |'))
    ).toBe(laterFenceSource.replace('| [x] todo |', '| [ ] todo |'))
  })

  it('blocks toggleRichMarkdownChecklist when the editor is read-only via setEditable(false, false)', () => {
    const editor = createRealEditor('| Task |\n| --- |\n| [ ] todo |\n', true)
    try {
      let todoPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes('todo')) {
          todoPos = pos
        }
      })
      expect(todoPos).toBeGreaterThan(0)
      editor.commands.setTextSelection(todoPos)
      editor.setEditable(false, false)

      expect(toggleRichMarkdownChecklist(editor)).toBe(false)
      expect(collectCellCheckboxes(editor).map((entry) => entry.checked)).toEqual([false])
      expect(editor.getMarkdown()).toContain('| [ ] todo |')
    } finally {
      editor.destroy()
    }
  })

  it('detects table context accurately without nodesBetween, forwards ordinary cell tokens untouched, and normalizes structural moves', () => {
    const editor = createRealEditor(
      'Before\n\n| A | B |\n| --- | --- |\n| [ ] one | two |\n| three | four |\n\nAfter',
      true
    )
    try {
      let beforePos = -1
      let onePos = -1
      let afterPos = -1
      const cellPositions: number[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Before') {
          beforePos = pos
        }
        if (node.isText && node.text?.includes('one')) {
          onePos = pos
        }
        if (node.isText && node.text === 'After') {
          afterPos = pos
        }
        if (node.type.name === 'tableCell') {
          cellPositions.push(pos)
        }
      })

      editor.commands.setTextSelection(beforePos)
      expect(isSelectionInTable(editor.state)).toBe(false)

      editor.commands.setTextSelection(onePos)
      expect(isSelectionInTable(editor.state)).toBe(true)

      // Mixed selections spanning outside and inside/across a table are not purely in a table.
      editor.commands.setTextSelection({ from: beforePos, to: onePos })
      expect(isSelectionInTable(editor.state)).toBe(false)
      editor.commands.setTextSelection({ from: beforePos, to: afterPos })
      expect(isSelectionInTable(editor.state)).toBe(false)

      // CellSelection is in a table and bulk checklist toggles all selected cells cleanly.
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, cellPositions[0]!, cellPositions[3]!)
        )
      )
      expect(isSelectionInTable(editor.state)).toBe(true)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(4)
      expect(toggleRichMarkdownChecklist(editor)).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(0)
      expect(editor.commands.undo()).toBe(true)
      expect(collectCellCheckboxes(editor)).toHaveLength(4)

      // Inserting a paragraph before paragraph 0 of a table cell turns the shifted checkbox into text.
      const firstCellPos = cellPositions[0]!
      const emptyPara = editor.state.schema.nodes.paragraph.create()
      editor.view.dispatch(editor.state.tr.insert(firstCellPos + 1, emptyPara))
      expect(collectCellCheckboxes(editor)).toHaveLength(3)
      expect(editor.state.doc.nodeAt(firstCellPos)?.textContent).toContain('[ ]')
    } finally {
      editor.destroy()
    }

    // Ordinary cell tokens are forwarded directly without iterating or slicing the array.
    let iteratorCalls = 0
    const ordinaryTokens = [
      { type: 'text', raw: 'plain ', text: 'plain ' },
      { type: 'strong', raw: '**a**', text: 'a' },
      { type: 'strong', raw: '**b**', text: 'b' }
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
})
