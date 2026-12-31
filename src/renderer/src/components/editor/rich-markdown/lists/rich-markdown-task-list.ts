import {
  mergeAttributes,
  type MarkdownLexerConfiguration,
  type MarkdownToken,
  type MarkdownTokenizer
} from '@tiptap/core'
import { TaskList } from '@tiptap/extension-list'
import { readOrderedTaskListAttrs, setTaskListNumbering } from './rich-markdown-ordered-task-list'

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
    tokenize(src, tokens, lexer) {
      // Why: the base tokenizer scans the full remaining source before rejecting a non-list.
      if (typeof baseTokenizer.start === 'function' && baseTokenizer.start(src) !== 0) {
        return undefined
      }
      const token = baseTokenizer.tokenize(src, tokens, lexer)
      if (token) {
        normalizeTaskListToken(token, lexer)
      }
      return token
    }
  },
  // Why: a numbered checklist (`1. [ ] text`) stays a task list, so every list holds one item type;
  // these attributes carry its numbering to the DOM and back to Markdown.
  addAttributes() {
    return {
      ordered: {
        default: false,
        rendered: false,
        parseHTML: (element) => element.tagName === 'OL'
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
    const { ordered, start, delimiter } = readOrderedTaskListAttrs(token)
    return helpers.createNode(
      'taskList',
      ordered ? { ordered, start, delimiter } : {},
      helpers.parseChildren(token.items ?? [])
    )
  },
  addCommands() {
    return {
      ...this.parent?.(),
      toggleTaskList:
        () =>
        ({ commands, tr }) => {
          // The stock toggle joins the list below into the new one, which would drop its numbers.
          const range = tr.selection.$from.blockRange(tr.selection.$to)
          const next = range?.parent.maybeChild(range.endIndex)
          const numbering = next?.type.name === this.name ? next.attrs : {}
          return commands.toggleList(this.name, this.options.itemTypeName, false, numbering)
        },
      // Why: the stock toggles lift the item out of a checklist and drop its tick. Inside one,
      // "Ordered list" switches the numbering and "Bullet list" removes it; ticks stay.
      toggleOrderedList: () => (props) =>
        setTaskListNumbering(props, 'toggle') ||
        props.commands.toggleList('orderedList', 'listItem'),
      toggleBulletList: () => (props) =>
        setTaskListNumbering(props, false) || props.commands.toggleList('bulletList', 'listItem')
    }
  }
})
