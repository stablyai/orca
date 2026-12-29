import {
  InputRule,
  Node,
  type Editor,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownToken
} from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { CellSelection, isInTable, selectionCell } from '@tiptap/pm/tables'
import { translate } from '@/i18n/i18n'

export const TABLE_CELL_CHECKBOX_NODE = 'tableCellCheckbox'

const CELL_CHECKBOX_PREFIX = /^\[([ xX])\](?=[ \t]|$)/
const CELL_CHECKBOX_INPUT_RULE = /^\[([ \u00a0xX]?)\][ \u00a0]$/
const HTML_LINE_BREAK = /^<br\s*\/?>$/i
const CELL_CHECKBOX_NORMALIZE_KEY = new PluginKey('richMarkdownCellCheckboxNormalize')

function isCheckedMarkerChar(char: string | undefined): boolean {
  return char === 'x' || char === 'X'
}

function isTableCellNode(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === 'tableCell' || node?.type.name === 'tableHeader'
}

function isValidCellCheckboxPosition(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = doc.resolve(pos)
  return (
    $pos.depth >= 2 &&
    $pos.parent.type.name === 'paragraph' &&
    $pos.parentOffset === 0 &&
    isTableCellNode($pos.node($pos.depth - 1)) &&
    $pos.index($pos.depth - 1) === 0
  )
}

function markerForChecked(checked: unknown): '[x]' | '[ ]' {
  return checked ? '[x]' : '[ ]'
}

function isCellHardBreakToken(token: MarkdownToken | undefined): boolean {
  return (
    token?.type === 'br' ||
    (token?.type === 'rawMarkdownHtmlInline' &&
      typeof token.text === 'string' &&
      HTML_LINE_BREAK.test(token.text.trim()))
  )
}

function isHardBreakContentNode(node: JSONContent | undefined): boolean {
  return (
    node?.type === 'hardBreak' ||
    (node?.type === 'rawMarkdownHtmlInline' &&
      typeof node.attrs?.value === 'string' &&
      HTML_LINE_BREAK.test(node.attrs.value.trim()))
  )
}

export function parseTableCellInline(
  tokens: MarkdownToken[] | undefined,
  helpers: MarkdownParseHelpers
): JSONContent[] {
  if (!tokens || tokens.length === 0) {
    return helpers.parseInline(tokens ?? [])
  }
  const [first, ...rest] = tokens
  if (
    first?.type !== 'text' ||
    typeof first.raw !== 'string' ||
    typeof first.text !== 'string' ||
    first.tokens !== undefined
  ) {
    return helpers.parseInline(tokens)
  }
  const rawMatch = CELL_CHECKBOX_PREFIX.exec(first.raw)
  const textMatch = CELL_CHECKBOX_PREFIX.exec(first.text)
  if (!rawMatch || !textMatch || rawMatch[1] !== textMatch[1]) {
    return helpers.parseInline(tokens)
  }
  const rawRest = first.raw.slice(rawMatch[0].length)
  const textRest = first.text.slice(textMatch[0].length)
  // When the marker ends the text token, require end of cell or a line break so `[ ]`code`` stays plain text.
  if (rawRest.length === 0 || textRest.length === 0) {
    if (
      rawRest.length !== 0 ||
      textRest.length !== 0 ||
      (rest.length > 0 && !isCellHardBreakToken(rest[0]))
    ) {
      return helpers.parseInline(tokens)
    }
    return [
      helpers.createNode(TABLE_CELL_CHECKBOX_NODE, { checked: isCheckedMarkerChar(rawMatch[1]) }),
      ...(rest.length > 0 ? helpers.parseInline(rest) : [])
    ]
  }
  const remainingTokens: MarkdownToken[] = [{ ...first, raw: rawRest, text: textRest }, ...rest]
  return [
    helpers.createNode(TABLE_CELL_CHECKBOX_NODE, { checked: isCheckedMarkerChar(rawMatch[1]) }),
    ...helpers.parseInline(remainingTokens)
  ]
}

export function ensureSpaceAfterLeadingCellCheckbox(
  nodes: JSONContent | JSONContent[],
  markdown: string
): string {
  const firstParagraph = Array.isArray(nodes) ? nodes[0] : nodes
  if (
    firstParagraph?.type === 'paragraph' &&
    firstParagraph.content?.[0]?.type === TABLE_CELL_CHECKBOX_NODE &&
    !isHardBreakContentNode(firstParagraph.content[1]) &&
    /^\[[ xX]\](?![ \t]|$)/.test(markdown)
  ) {
    return `${markdown.slice(0, 3)} ${markdown.slice(3)}`
  }
  return markdown
}

function collectChangedScanRanges(
  transactions: readonly Transaction[],
  doc: ProseMirrorNode
): [number, number][] {
  const ranges: [number, number][] = []
  const maxPos = doc.content.size
  for (let trIndex = 0; trIndex < transactions.length; trIndex += 1) {
    const tr = transactions[trIndex]
    if (!tr.docChanged) {
      continue
    }
    for (let stepIndex = 0; stepIndex < tr.mapping.maps.length; stepIndex += 1) {
      tr.mapping.maps[stepIndex].forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        let from = tr.mapping.slice(stepIndex + 1).map(newStart, -1)
        let to = tr.mapping.slice(stepIndex + 1).map(newEnd, 1)
        for (let nextTr = trIndex + 1; nextTr < transactions.length; nextTr += 1) {
          from = transactions[nextTr].mapping.map(from, -1)
          to = transactions[nextTr].mapping.map(to, 1)
        }
        const clampedFrom = Math.max(0, Math.min(from, maxPos))
        const clampedTo = Math.max(clampedFrom, Math.min(to, maxPos))
        const $from = doc.resolve(clampedFrom)
        const $to = doc.resolve(clampedTo)
        const scanFrom = $from.depth > 0 ? $from.before($from.depth) : 0
        const scanTo = $to.depth > 0 ? $to.after($to.depth) : maxPos
        ranges.push([scanFrom, scanTo])
      })
    }
  }
  return ranges
}

export function toggleRichMarkdownChecklist(editor: Editor): boolean {
  if (!isInTable(editor.state)) {
    editor.commands.focus()
    return editor.commands.toggleTaskList()
  }
  editor.commands.focus()
  return editor.commands.command(({ state, tr, dispatch }) => {
    const checkboxType = state.schema.nodes[TABLE_CELL_CHECKBOX_NODE]
    if (!checkboxType) {
      return false
    }
    const cells: { cell: ProseMirrorNode; pos: number }[] = []
    if (state.selection instanceof CellSelection) {
      state.selection.forEachCell((cell, pos) => {
        cells.push({ cell, pos })
      })
    } else {
      const $cell = selectionCell(state)
      const cell = $cell.nodeAfter
      if (cell) {
        cells.push({ cell, pos: $cell.pos })
      }
    }
    const targets = cells.filter(({ cell }) => cell.firstChild?.type.name === 'paragraph')
    if (targets.length === 0) {
      return false
    }
    const allHaveCheckbox = targets.every(
      ({ cell }) => cell.firstChild?.firstChild?.type === checkboxType
    )
    targets.sort((a, b) => b.pos - a.pos)
    let changed = false
    let insertedEmptyCaretPos: number | null = null
    for (const { cell, pos } of targets) {
      const paragraph = cell.firstChild!
      const paraStart = pos + 2
      const firstChild = paragraph.firstChild
      if (allHaveCheckbox) {
        if (firstChild?.type !== checkboxType) {
          continue
        }
        const nextNode = paragraph.childCount > 1 ? paragraph.child(1) : null
        const deleteEnd =
          nextNode?.isText && nextNode.text?.startsWith(' ') ? paraStart + 2 : paraStart + 1
        tr.delete(paraStart, deleteEnd)
        changed = true
        continue
      }
      if (firstChild?.type === checkboxType) {
        continue
      }
      const startsWithSpace = firstChild?.isText && /^[ \t]/.test(firstChild.text ?? '')
      if (startsWithSpace) {
        tr.insert(paraStart, checkboxType.create({ checked: false }))
      } else {
        tr.insert(paraStart, [checkboxType.create({ checked: false }), state.schema.text(' ')])
        if (targets.length === 1 && paragraph.content.size === 0) {
          insertedEmptyCaretPos = paraStart + 2
        }
      }
      changed = true
    }
    if (!changed) {
      return false
    }
    if (insertedEmptyCaretPos !== null) {
      tr.setSelection(TextSelection.create(tr.doc, insertedEmptyCaretPos))
    }
    dispatch?.(tr)
    return true
  })
}

export const RichMarkdownCellCheckbox = Node.create({
  name: TABLE_CELL_CHECKBOX_NODE,
  priority: 200,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      checked: {
        default: false
      }
    }
  },

  parseHTML() {
    return [
      {
        tag: `span[data-type="${TABLE_CELL_CHECKBOX_NODE}"]`,
        getAttrs: (element) => {
          if (typeof element === 'string') {
            return false
          }
          return {
            checked: element.getAttribute('data-checked') === 'true'
          }
        }
      }
    ]
  },

  renderHTML({ node }) {
    const checked = Boolean(node.attrs.checked)
    return [
      'span',
      {
        'data-type': TABLE_CELL_CHECKBOX_NODE,
        'data-checked': checked ? 'true' : 'false'
      },
      markerForChecked(checked)
    ]
  },

  renderText({ node }) {
    return markerForChecked(node.attrs.checked)
  },

  renderMarkdown(node) {
    return markerForChecked(node.attrs?.checked)
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      let currentNode = node
      const label = document.createElement('label')
      label.className = 'rich-markdown-cell-checkbox'
      label.contentEditable = 'false'
      label.dataset.type = TABLE_CELL_CHECKBOX_NODE

      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.setAttribute(
        'aria-label',
        translate('editor.richMarkdown.tableCellCheckbox.label', 'Toggle checkbox')
      )

      const sync = (nextNode: ProseMirrorNode): void => {
        const checked = Boolean(nextNode.attrs.checked)
        label.dataset.checked = checked ? 'true' : 'false'
        checkbox.checked = checked
      }
      sync(currentNode)

      // Keep the editor selection in place when clicking the checkbox.
      label.addEventListener('mousedown', (event) => {
        event.preventDefault()
      })

      checkbox.addEventListener('change', () => {
        const nextChecked = checkbox.checked
        if (!editor.isEditable || typeof getPos !== 'function') {
          sync(currentNode)
          return
        }
        const pos = getPos()
        if (typeof pos !== 'number') {
          sync(currentNode)
          return
        }
        const liveNode = editor.state.doc.nodeAt(pos)
        if (!liveNode || liveNode.type !== this.type) {
          sync(currentNode)
          return
        }
        if (Boolean(liveNode.attrs.checked) === nextChecked) {
          return
        }
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...liveNode.attrs,
            checked: nextChecked
          })
        )
      })

      label.appendChild(checkbox)

      return {
        dom: label,
        update: (updatedNode) => {
          if (updatedNode.type !== this.type) {
            return false
          }
          currentNode = updatedNode
          sync(updatedNode)
          return true
        },
        stopEvent: (event) => {
          if (!(event.target instanceof globalThis.Node) || !label.contains(event.target)) {
            return false
          }
          if (event.type === 'mousedown' || event.type === 'click' || event.type === 'change') {
            return true
          }
          return (
            event instanceof KeyboardEvent &&
            event.type === 'keydown' &&
            event.target === checkbox &&
            (event.key === ' ' || event.key === 'Enter')
          )
        },
        ignoreMutation: () => true
      }
    }
  },

  addKeyboardShortcuts() {
    return {
      Space: () => {
        const { state } = this.editor
        if (
          !this.editor.isEditable ||
          !(state.selection instanceof NodeSelection) ||
          state.selection.node.type !== this.type
        ) {
          return false
        }
        const pos = state.selection.from
        const node = state.selection.node
        const tr = state.tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          checked: !node.attrs.checked
        })
        tr.setSelection(NodeSelection.create(tr.doc, pos))
        this.editor.view.dispatch(tr)
        return true
      }
    }
  },

  addInputRules() {
    return [
      new InputRule({
        find: CELL_CHECKBOX_INPUT_RULE,
        handler: ({ state, range, match }) => {
          if (!isValidCellCheckboxPosition(state.doc, range.from)) {
            return
          }
          if (state.doc.resolve(range.to).nodeAfter?.type === this.type) {
            return
          }
          state.tr.replaceWith(range.from, range.to, [
            this.type.create({ checked: isCheckedMarkerChar(match[1]) }),
            state.schema.text(' ')
          ])
        }
      })
    ]
  },

  addProseMirrorPlugins() {
    const checkboxType = this.type
    return [
      new Plugin({
        key: CELL_CHECKBOX_NORMALIZE_KEY,
        appendTransaction(transactions, _oldState, newState) {
          const ranges = collectChangedScanRanges(transactions, newState.doc)
          if (ranges.length === 0) {
            return null
          }
          const invalidNodes = new Map<number, ProseMirrorNode>()
          for (const [scanFrom, scanTo] of ranges) {
            newState.doc.nodesBetween(scanFrom, scanTo, (node, pos) => {
              if (node.type === checkboxType && !isValidCellCheckboxPosition(newState.doc, pos)) {
                invalidNodes.set(pos, node)
                return false
              }
              return node.type.name !== 'codeBlock'
            })
          }
          if (invalidNodes.size === 0) {
            return null
          }
          const tr = newState.tr
          const sorted = [...invalidNodes.entries()].sort((a, b) => b[0] - a[0])
          for (const [pos, node] of sorted) {
            tr.replaceWith(
              pos,
              pos + 1,
              newState.schema.text(markerForChecked(node.attrs.checked), node.marks)
            )
          }
          return tr
        }
      })
    ]
  }
})
