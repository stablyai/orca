import {
  InputRule,
  Node,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownToken
} from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state'
import { translate } from '@/i18n/i18n'
import {
  findInvalidCellCheckboxesInTransactions,
  isFirstParagraphInTableCell
} from './rich-markdown-cell-checkbox-normalize'

export const TABLE_CELL_CHECKBOX_NODE = 'tableCellCheckbox'

const CELL_CHECKBOX_PREFIX = /^\[([ xX])\](?=[ \t]|$)/
const SHORTCUT_CHECKBOX_LINK = /^\[([ xX])\]$/
const LEADING_SPACE = /^[ \t]/
const CELL_CHECKBOX_INPUT_RULE = /^\[([ \u00a0xX]?)\][ \u00a0]$/
const HTML_LINE_BREAK = /^<br\s*\/?>$/i
export const CELL_CHECKBOX_NORMALIZE_KEY = new PluginKey('richMarkdownCellCheckboxNormalize')
export const CELL_CHECKBOX_CLOSE_HISTORY_KEY = new PluginKey('richMarkdownCellCheckboxCloseHistory')

const isCheckedChar = (ch: string | undefined): boolean => ch === 'x' || ch === 'X'
const markerForChecked = (checked: unknown): '[x]' | '[ ]' => (checked ? '[x]' : '[ ]')
const isHtmlBreak = (val: unknown): boolean =>
  typeof val === 'string' && HTML_LINE_BREAK.test(val.trim())
const isBreakToken = (tok: MarkdownToken | undefined): boolean =>
  tok?.type === 'br' || (tok?.type === 'rawMarkdownHtmlInline' && isHtmlBreak(tok.text))

function extractLeadingCellCheckbox(
  tokens: MarkdownToken[]
): { checked: boolean; rest: MarkdownToken[] } | null {
  const first = tokens[0]
  if (!first || typeof first.raw !== 'string' || first.raw.charCodeAt(0) !== 91) {
    return null
  }
  if (first.type === 'link') {
    const match = SHORTCUT_CHECKBOX_LINK.exec(first.raw)
    if (!match) {
      return null
    }
    const second = tokens[1]
    const hasSpace =
      second?.type === 'text' &&
      typeof second.raw === 'string' &&
      typeof second.text === 'string' &&
      LEADING_SPACE.test(second.raw) &&
      LEADING_SPACE.test(second.text)
    if (tokens.length > 1 && !hasSpace && !isBreakToken(second)) {
      return null
    }
    return { checked: isCheckedChar(match[1]), rest: tokens.length > 1 ? tokens.slice(1) : [] }
  }
  if (first.type !== 'text' || typeof first.text !== 'string' || first.tokens !== undefined) {
    return null
  }
  const rawMatch = CELL_CHECKBOX_PREFIX.exec(first.raw)
  const textMatch = CELL_CHECKBOX_PREFIX.exec(first.text)
  if (!rawMatch || !textMatch || rawMatch[1] !== textMatch[1]) {
    return null
  }
  const rawRest = first.raw.slice(rawMatch[0].length)
  const textRest = first.text.slice(textMatch[0].length)
  // Require end of cell or a line break when the marker ends the text token so `[ ]`code`` stays plain text.
  if (rawRest.length === 0 || textRest.length === 0) {
    if (
      rawRest.length !== 0 ||
      textRest.length !== 0 ||
      (tokens.length > 1 && !isBreakToken(tokens[1]))
    ) {
      return null
    }
    return { checked: isCheckedChar(rawMatch[1]), rest: tokens.length > 1 ? tokens.slice(1) : [] }
  }
  const head = { ...first, raw: rawRest, text: textRest }
  return {
    checked: isCheckedChar(rawMatch[1]),
    rest: tokens.length === 1 ? [head] : [head, ...tokens.slice(1)]
  }
}

export function parseTableCellInline(
  tokens: MarkdownToken[] | undefined,
  helpers: MarkdownParseHelpers
): JSONContent[] {
  if (!tokens || tokens.length === 0) {
    return helpers.parseInline(tokens ?? [])
  }
  const extracted = extractLeadingCellCheckbox(tokens)
  if (!extracted) {
    return helpers.parseInline(tokens)
  }
  const checkbox = helpers.createNode(TABLE_CELL_CHECKBOX_NODE, { checked: extracted.checked })
  return extracted.rest.length > 0 ? [checkbox, ...helpers.parseInline(extracted.rest)] : [checkbox]
}

export function ensureSpaceAfterLeadingCellCheckbox(
  nodes: JSONContent | JSONContent[],
  markdown: string
): string {
  const firstParagraph = Array.isArray(nodes) ? nodes[0] : nodes
  const second = firstParagraph?.content?.[1]
  const followedByBreak =
    second?.type === 'hardBreak' ||
    (second?.type === 'rawMarkdownHtmlInline' && isHtmlBreak(second.attrs?.value))
  if (
    firstParagraph?.type === 'paragraph' &&
    firstParagraph.content?.[0]?.type === TABLE_CELL_CHECKBOX_NODE &&
    !followedByBreak &&
    /^\[[ xX]\](?![ \t]|$)/.test(markdown)
  ) {
    return `${markdown.slice(0, 3)} ${markdown.slice(3)}`
  }
  return markdown
}

export const RichMarkdownCellCheckbox = Node.create({
  name: TABLE_CELL_CHECKBOX_NODE,
  priority: 200,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ checked: { default: false } }),
  parseHTML: () => [
    {
      tag: `span[data-type="${TABLE_CELL_CHECKBOX_NODE}"]`,
      getAttrs: (el) =>
        typeof el === 'string' ? false : { checked: el.getAttribute('data-checked') === 'true' }
    }
  ],
  renderHTML({ node }) {
    const checked = Boolean(node.attrs.checked)
    return [
      'span',
      { 'data-type': TABLE_CELL_CHECKBOX_NODE, 'data-checked': String(checked) },
      markerForChecked(checked)
    ]
  },
  renderText: ({ node }) => markerForChecked(node.attrs.checked),
  renderMarkdown: (node) => markerForChecked(node.attrs?.checked),

  addNodeView() {
    return ({ node, getPos, editor }) => {
      let currentNode = node
      const label = Object.assign(document.createElement('label'), {
        className: 'rich-markdown-cell-checkbox',
        contentEditable: 'false'
      })
      label.dataset.type = TABLE_CELL_CHECKBOX_NODE

      const checkbox = Object.assign(document.createElement('input'), { type: 'checkbox' })
      checkbox.setAttribute(
        'aria-label',
        translate('editor.richMarkdown.tableCellCheckbox.label', 'Toggle checkbox')
      )

      const sync = (nextNode: ProseMirrorNode): void => {
        const checked = Boolean(nextNode.attrs.checked)
        label.dataset.checked = String(checked)
        checkbox.checked = checked
      }
      sync(currentNode)

      // Keep the editor selection in place when clicking the checkbox.
      label.addEventListener('mousedown', (event) => event.preventDefault())
      checkbox.addEventListener('change', () => {
        const pos = editor.isEditable && typeof getPos === 'function' ? getPos() : null
        const liveNode = typeof pos === 'number' ? editor.state.doc.nodeAt(pos) : null
        if (typeof pos !== 'number' || !liveNode || liveNode.type !== this.type) {
          return sync(currentNode)
        }
        if (Boolean(liveNode.attrs.checked) !== checkbox.checked) {
          editor.view.dispatch(
            editor.state.tr.setNodeMarkup(pos, undefined, {
              ...liveNode.attrs,
              checked: checkbox.checked
            })
          )
        }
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
        stopEvent: (event) =>
          event.target instanceof globalThis.Node &&
          label.contains(event.target) &&
          (event.type === 'mousedown' ||
            event.type === 'click' ||
            event.type === 'change' ||
            (event instanceof KeyboardEvent &&
              event.type === 'keydown' &&
              event.target === checkbox &&
              (event.key === ' ' || event.key === 'Enter'))),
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
        const { from: pos, node } = state.selection
        const tr = state.tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          checked: !node.attrs.checked
        })
        this.editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)))
        return true
      }
    }
  },

  addInputRules() {
    return [
      new InputRule({
        find: CELL_CHECKBOX_INPUT_RULE,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from)
          if (
            !isFirstParagraphInTableCell($from) ||
            $from.parentOffset !== 0 ||
            state.doc.resolve(range.to).nodeAfter?.type === this.type
          ) {
            return
          }
          state.tr.replaceWith(range.from, range.to, [
            this.type.create({ checked: isCheckedChar(match[1]) }),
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
          const invalidNodes = findInvalidCellCheckboxesInTransactions(
            transactions,
            newState,
            checkboxType,
            CELL_CHECKBOX_NORMALIZE_KEY
          )
          if (invalidNodes.size === 0) {
            return transactions.some(
              (tr) => tr.docChanged && tr.getMeta(CELL_CHECKBOX_CLOSE_HISTORY_KEY) === true
            )
              ? closeHistory(newState.tr)
              : null
          }
          const tr = newState.tr
          for (const [pos, node] of [...invalidNodes.entries()].sort((a, b) => b[0] - a[0])) {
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
