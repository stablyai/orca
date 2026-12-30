import type React from 'react'
import type { Editor } from '@tiptap/react'
import type { ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import type { ToggleHeadingVariant } from '../details/details-markdown-html'

export type SlashMenuState = {
  query: string
  from: number
  to: number
  left: number
  top: number
}

export type SlashCommandId =
  | 'text'
  | 'toggle-text'
  | 'heading-1'
  | 'toggle-h1'
  | 'heading-2'
  | 'toggle-h2'
  | 'heading-3'
  | 'toggle-h3'
  | 'heading-4'
  | 'toggle-h4'
  | 'heading-5'
  | 'toggle-h5'
  | 'task-list'
  | 'bullet-list'
  | 'ordered-list'
  | 'blockquote'
  | 'code-block'
  | 'divider'
  | 'image'
  | 'table'
  | 'mermaid'
  | 'inline-math'
  | 'math-block'
  | 'emoji'

export type SlashCommandIcon =
  | { kind: 'component'; component: React.ComponentType<{ className?: string }> }
  | { kind: 'text'; value: string }

export type SlashCommandGroup =
  | 'Headings'
  | 'Toggle headings'
  | 'Basic blocks'
  | 'Advanced'
  | 'Media'
  | 'Others'

export type SlashCommand = {
  id: SlashCommandId
  label: string
  /** The untranslated label, so English names still filter the menu in any UI language. */
  englishLabel: string
  aliases: string[]
  icon: SlashCommandIcon
  group: SlashCommandGroup
  description: string
  run: (editor: Editor) => void
}

const TABLE_CELL_DISALLOWED_SLASH_COMMANDS = new Set<SlashCommandId>([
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
  'toggle-h2',
  'toggle-h3',
  'toggle-h4',
  'toggle-h5',
  'mermaid'
])

function findTableAncestorDepth($pos: ResolvedPos): number {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === 'table') {
      return depth
    }
  }
  return -1
}

export function isSelectionInTable(state: EditorState | null | undefined): boolean {
  if (!state) {
    return false
  }
  const { selection } = state
  if (selection instanceof CellSelection) {
    return true
  }
  if (selection instanceof NodeSelection) {
    return selection.node.type.name === 'table' || findTableAncestorDepth(selection.$from) > 0
  }
  const tableDepth = findTableAncestorDepth(selection.$from)
  if (selection.empty) {
    return tableDepth > 0
  }
  if (tableDepth > 0) {
    return selection.to <= selection.$from.end(tableDepth)
  }
  const nodeAfter = selection.$from.nodeAfter
  return (
    nodeAfter?.type.name === 'table' && selection.$from.pos + nodeAfter.nodeSize >= selection.to
  )
}

export function isRichMarkdownBlockInsertDisabled(
  editor: Editor | null | undefined,
  commandId: SlashCommandId,
  inTable?: boolean
): boolean {
  if (!TABLE_CELL_DISALLOWED_SLASH_COMMANDS.has(commandId)) {
    return false
  }
  return inTable ?? isSelectionInTable(editor?.state)
}

export function icon(component: React.ComponentType<{ className?: string }>): SlashCommandIcon {
  return { kind: 'component', component }
}

export function textIcon(value: string): SlashCommandIcon {
  return { kind: 'text', value }
}

export function insertTextWithSelection(
  editor: Editor,
  text: string,
  selectionStartOffset?: number,
  selectionEndOffset = selectionStartOffset
): void {
  editor.commands.command(({ state, dispatch }) => {
    const from = state.selection.from
    const tr = state.tr.insertText(text, from, state.selection.to)

    if (selectionStartOffset !== undefined) {
      const selectionFrom = from + selectionStartOffset
      const selectionTo = from + (selectionEndOffset ?? selectionStartOffset)
      tr.setSelection(TextSelection.create(tr.doc, selectionFrom, selectionTo))
    }

    dispatch?.(tr.scrollIntoView())
    return true
  })
}

export function insertCodeBlock(editor: Editor, language: string, text: string): void {
  if (isRichMarkdownBlockInsertDisabled(editor, 'code-block')) {
    return
  }
  editor.commands.command(({ state, dispatch }) => {
    const codeBlockType = state.schema.nodes.codeBlock
    if (!codeBlockType) {
      return false
    }
    const node = codeBlockType.create({ language }, text ? state.schema.text(text) : undefined)
    const tr = state.tr.replaceSelectionWith(node).scrollIntoView()
    // The insertion leaves the selection in the text after the block, not in the block.
    let cursor = tr.selection.from
    tr.mapping.maps.at(-1)?.forEach((_oldStart, _oldEnd, start, end) =>
      tr.doc.nodesBetween(start, end, (child, pos) => {
        cursor = child.type === codeBlockType ? pos + 1 : cursor
      })
    )
    tr.setSelection(TextSelection.create(tr.doc, cursor))
    dispatch?.(tr)
    return true
  })
}

export function insertToggle(editor: Editor, variant?: ToggleHeadingVariant): void {
  if (isRichMarkdownBlockInsertDisabled(editor, 'toggle-text')) {
    return
  }
  const insertAt = editor.state.selection.from

  editor
    .chain()
    .focus()
    .insertContentAt(insertAt, {
      type: 'details',
      attrs: {
        open: true,
        ...(variant ? { variant } : {})
      },
      content: [
        {
          type: 'detailsSummary'
        },
        {
          type: 'detailsContent',
          content: [{ type: 'paragraph' }]
        }
      ]
    })
    .command(({ tr }) => {
      // A list item keeps its first paragraph above the toggle, which moves the title one further.
      tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1)))
      return true
    })
    .run()
}
