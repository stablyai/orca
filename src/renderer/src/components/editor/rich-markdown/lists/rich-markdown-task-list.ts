import {
  parseIndentedBlocks,
  findParentNode,
  mergeAttributes,
  type MarkdownLexerConfiguration,
  type MarkdownToken,
  type MarkdownTokenizer
} from '@tiptap/core'
import { taskAttributes } from './rich-markdown-task-state'
import { TaskList } from '@tiptap/extension-list'
import {
  continueListNumbers,
  keepNumberedTaskMarkers,
  keepTicks,
  readOrderedTaskListAttrs,
  setTaskListNumbering
} from './rich-markdown-ordered-task-list'

const baseTokenizer = TaskList.config.markdownTokenizer as MarkdownTokenizer

function inlineTokenSpansLineBreak(tokens: MarkdownToken[], lineBreak: number): boolean {
  let offset = 0
  for (const token of tokens) {
    if (typeof token.raw !== 'string') {
      return false
    }
    const end = offset + token.raw.length
    if (offset <= lineBreak && end > lineBreak) {
      return token.type !== 'text'
    }
    offset = end
  }
  return false
}

function normalizeTaskListToken(token: MarkdownToken, lexer: MarkdownLexerConfiguration): void {
  if (token.type === 'taskItem') {
    for (const nested of token.nestedTokens ?? []) {
      if (
        nested.type === 'paragraph' &&
        typeof nested.text === 'string' &&
        /^[ \t]/m.test(nested.text)
      ) {
        // Why: Tiptap dedents task children by two columns, leaving deeper paragraph indent as text.
        nested.text = nested.text.replace(/^[ \t]+/gm, '')
        nested.raw = nested.text
        nested.tokens = lexer.inlineTokens(nested.text)
      }
    }
  }
  const firstNested = token.nestedTokens?.[0]
  if (
    token.type === 'taskItem' &&
    firstNested?.type === 'code' &&
    firstNested.codeBlockStyle === 'indented' &&
    typeof firstNested.text === 'string'
  ) {
    // Tiptap re-lexes aligned no-blank task continuations as indented code.
    firstNested.type = 'paragraph'
    firstNested.raw = firstNested.text
    firstNested.tokens = lexer.inlineTokens(firstNested.text)
    delete firstNested.codeBlockStyle
  }

  if (
    token.type === 'taskItem' &&
    (firstNested?.type === 'paragraph' || firstNested?.type === 'text') &&
    typeof token.text === 'string' &&
    typeof firstNested.text === 'string'
  ) {
    const text = `${token.text}\n${firstNested.text}`
    const inlineTokens = lexer.inlineTokens(text)
    if (inlineTokenSpansLineBreak(inlineTokens, token.text.length)) {
      token.text = text
      token.tokens = inlineTokens
      token.nestedTokens.shift()
    }
  }

  if (token.type === 'taskItem') {
    for (const nested of token.nestedTokens ?? []) {
      if (nested.type === 'text') {
        nested.type = 'paragraph'
      }
    }
  }

  for (const child of [...(token.items ?? []), ...(token.nestedTokens ?? [])]) {
    normalizeTaskListToken(child, lexer)
  }
}

export const RichMarkdownTaskList = TaskList.extend({
  markdownTokenizer: {
    ...baseTokenizer,
    // Why: marked probes `start` mid-paragraph, so `\`- [ ] x\`` in inline code split the paragraph and broke the saved file.
    start: () => -1,
    tokenize(src, _tokens, lexer) {
      if (!/^\s*[-+*]\s+\[[ xX/-]\]\s+/.test(src)) {
        return undefined
      }
      // Tiptap's built-in task tokenizer only accepts spaces and x inside the brackets.
      const parsed = parseIndentedBlocks(
        src,
        {
          itemPattern: /^(\s*)[-+*]\s+\[([ xX/-])\]\s+(.*)$/,
          extractItemData: ([, indent, marker, mainContent]) => ({
            indentLevel: indent.length,
            mainContent,
            ...taskAttributes(marker)
          }),
          createToken: ({ indentLevel, mainContent, checked, taskMarker }, nestedTokens) => ({
            type: 'taskItem',
            raw: '',
            indentLevel,
            mainContent,
            text: mainContent,
            checked,
            taskMarker,
            tokens: lexer.inlineTokens(mainContent),
            nestedTokens
          })
        },
        lexer
      )
      if (!parsed) {
        return undefined
      }
      const token = { type: 'taskList', ...parsed }
      normalizeTaskListToken(token, lexer)
      return token
    }
  },
  // Why: a numbered checklist (`1. [ ] text`) stays a task list, so every list holds one item type;
  // these attributes carry its numbering to the DOM and back to Markdown.
  addAttributes() {
    return {
      // Named `type` because Tiptap joins adjacent lists only when that attribute matches.
      type: {
        default: null,
        rendered: false,
        parseHTML: (element) => (element.tagName === 'OL' ? 'ordered' : null)
      },
      start: {
        default: 1,
        rendered: false,
        parseHTML: (element) => {
          const start = Number.parseInt(element.getAttribute('start') ?? '', 10)
          return Number.isFinite(start) ? start : 1
        }
      },
      delimiter: {
        default: '.',
        rendered: false,
        parseHTML: (element) => (element.getAttribute('data-delimiter') === ')' ? ')' : '.')
      }
    }
  },
  parseHTML() {
    return [
      { tag: `ul[data-type="${this.name}"]`, priority: 51 },
      { tag: `ol[data-type="${this.name}"]`, priority: 51 }
    ]
  },
  renderHTML({ node, HTMLAttributes }) {
    const { ordered, start, delimiter } = readOrderedTaskListAttrs(node.attrs)
    const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
      'data-type': this.name
    })
    if (!ordered) {
      return ['ul', attributes, 0]
    }
    // A real <ol> numbers the items natively, from `start`, with no inline style.
    return [
      'ol',
      {
        ...attributes,
        ...(start === 1 ? {} : { start }),
        ...(delimiter === ')' ? { 'data-delimiter': delimiter } : {})
      },
      0
    ]
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode(
      'taskList',
      token.numbering ?? {},
      helpers.parseChildren(token.items ?? [])
    )
  },
  addCommands() {
    return {
      ...this.parent?.(),
      // Why: the stock toggles lift the item out of a checklist and drop its tick. Inside one,
      // "Ordered list" switches the numbering and "Bullet list" removes it; ticks stay.
      toggleOrderedList: () => (props) => {
        if (setTaskListNumbering(props, 'toggle')) {
          return true
        }
        const { tr, dispatch, commands } = props
        const docBefore = tr.doc
        if (!keepNumberedTaskMarkers(props, () => commands.toggleList('orderedList', 'listItem'))) {
          return false
        }
        const list = findParentNode((node) => node.type.name === 'orderedList')(tr.selection)
        // A list that was already there keeps its numbers.
        if (dispatch && list && docBefore.nodeAt(list.pos)?.type !== list.node.type) {
          continueListNumbers(tr, list.pos)
          continueListNumbers(tr, list.pos + list.node.nodeSize)
        }
        return true
      },
      toggleBulletList: () => (props) =>
        setTaskListNumbering(props, false) ||
        keepNumberedTaskMarkers(props, () => props.commands.toggleList('bulletList', 'listItem')),
      toggleTaskList: () => (props) =>
        keepTicks(props, () => props.commands.toggleList('taskList', 'taskItem'))
    }
  }
})
