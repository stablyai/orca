// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { CellSelection } from '@tiptap/pm/tables'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { slashCommands } from './rich-markdown-slash-command-catalog'
import {
  isRichMarkdownBlockInsertDisabled,
  isSelectionInTable,
  type SlashCommandId
} from './rich-markdown-slash-command-primitives'
import { runSlashCommand } from './rich-markdown-slash-commands'

const DISALLOWED_IDS: SlashCommandId[] = [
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
  'toggle-h1',
  'mermaid'
]

const FORBIDDEN_NODES = new Set(['codeBlock', 'horizontalRule', 'details', 'blockMath', 'heading'])

describe('rich markdown in-table block insert guards', () => {
  it('detects table selections and no-ops block/heading inserts inside cells', () => {
    const codec = createRichMarkdownEditorCodec()
    const source = 'Before\n\n| Done | Task |\n| --- | --- |\n| one | Ship |\n\nAfter'
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor(source, codec),
      contentType: 'markdown'
    })
    normalizeEmptyListItems(editor)
    try {
      const textPositions = new Map<string, number>()
      const cellPositions: number[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text) {
          textPositions.set(node.text, pos)
        } else if (node.type.name === 'tableCell') {
          cellPositions.push(pos)
        }
      })
      const beforePos = textPositions.get('Before')!
      const shipEnd = textPositions.get('Ship')! + 'Ship'.length
      const afterPos = textPositions.get('After')!

      editor.commands.setTextSelection(beforePos)
      expect(isSelectionInTable(editor.state)).toBe(false)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'table')).toBe(false)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'heading-4')).toBe(false)

      editor.commands.setTextSelection({ from: beforePos, to: shipEnd })
      expect(isSelectionInTable(editor.state)).toBe(false)
      editor.commands.setTextSelection({ from: beforePos, to: afterPos })
      expect(isSelectionInTable(editor.state)).toBe(false)

      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, cellPositions[0]!, cellPositions[1]!)
        )
      )
      expect(isSelectionInTable(editor.state)).toBe(true)

      editor.commands.setTextSelection(shipEnd)
      expect(isSelectionInTable(editor.state)).toBe(true)
      for (const id of DISALLOWED_IDS) {
        expect(isRichMarkdownBlockInsertDisabled(editor, id)).toBe(true)
        const command = slashCommands.find((entry) => entry.id === id)!
        command.run(editor)
        runSlashCommand(editor, { from: shipEnd, to: shipEnd }, command)
      }
      expect(isRichMarkdownBlockInsertDisabled(editor, 'task-list')).toBe(false)
      expect(isRichMarkdownBlockInsertDisabled(editor, 'inline-math')).toBe(false)

      const nodeNames: string[] = []
      editor.state.doc.descendants((node) => {
        nodeNames.push(node.type.name)
      })
      expect(nodeNames.filter((name) => name === 'table')).toHaveLength(1)
      expect(nodeNames.some((name) => FORBIDDEN_NODES.has(name))).toBe(false)
      expect(editor.getMarkdown()).toContain('| one  | Ship |')
    } finally {
      editor.destroy()
    }
  })
})
