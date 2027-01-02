import { InputRule, type JSONContent } from '@tiptap/core'
import { OrderedList } from '@tiptap/extension-list'
import { Plugin } from '@tiptap/pm/state'
import { takesOnlyPastedText } from '../clipboard/rich-markdown-paste-target'
import { isPartOfLinkAt } from '../links/rich-markdown-link-mark'
import { foldListItemDetails } from './rich-markdown-list-details'
import { ORDERED_LIST_MARKER_PATTERN } from './rich-markdown-ordered-list-lines'
import { tokenizeRichMarkdownOrderedList } from './rich-markdown-ordered-list-tokenizer'
import { orderedTaskListToken } from './rich-markdown-ordered-task-list'

const NUMBERED_LINE = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)

export const RichMarkdownOrderedList = OrderedList.extend({
  addInputRules() {
    // A linked number followed by a period is not a list marker, even on Enter.
    return (this.parent?.() ?? []).map(
      (rule) =>
        new InputRule({
          find: rule.find,
          handler: (props) => {
            const { state, range } = props
            const { link } = state.schema.marks
            return state.doc.rangeHasMark(range.from, range.to, link) &&
              !isPartOfLinkAt(state.doc.resolve(range.to), range, link)
              ? null
              : rule.handler(props)
          }
        })
    )
  },
  addAttributes() {
    // Why: Markdown reads only numeric markers, so a lettered HTML paste shows and saves as "1."
    const { type: _letteredType, ...attributes } = this.parent?.() ?? {}
    return attributes
  },
  parseMarkdown: (token, helpers) => {
    if (token.type !== 'list' || !token.ordered) {
      return []
    }
    const content = (token.items ?? []).map((item): JSONContent => {
      if (item.type !== 'list_item') {
        return helpers.parseChildren([item])[0]
      }
      // Under a bullet or in a lazy quote, Marked reads an item's paragraphs as text blocks.
      const children = foldListItemDetails(
        (item.tokens ?? []).flatMap((child) =>
          helpers.parseChildren([
            child.type === 'text' && child.tokens ? { ...child, type: 'paragraph' } : child
          ])
        )
      )
      // The schema opens an item with a paragraph, so a block on the marker line follows an empty one.
      if (children[0]?.type !== 'paragraph') {
        children.unshift({ type: 'paragraph', content: [] })
      }
      return { type: 'listItem', content: children }
    })
    // Zero is a valid start; Marked's empty string is not.
    const start = token.start === 0 ? 0 : token.start || 1
    return { type: 'orderedList', ...(start === 1 ? {} : { attrs: { start } }), content }
  },
  markdownTokenizer: {
    name: 'orderedList',
    level: 'block',
    start: () => -1,
    tokenize: (src, _tokens, lexer) => {
      const token = tokenizeRichMarkdownOrderedList(src, lexer)
      return token && orderedTaskListToken(token, lexer)
    }
  },
  addProseMirrorPlugins() {
    return (this.parent?.() ?? []).map((plugin) => {
      const { handlePaste } = plugin.props
      if (!handlePaste) {
        return plugin
      }
      return new Plugin({
        ...plugin.spec,
        props: {
          ...plugin.spec.props,
          // Why: upstream also turns pasted "a." and "iv." lines into a list, which would save as "1."
          handlePaste(view, event, slice) {
            const lines = event.clipboardData?.getData('text/plain').split('\n') ?? []
            return !takesOnlyPastedText(view.state.selection.$from) &&
              lines.every((line) => !line.trim() || NUMBERED_LINE.test(line))
              ? handlePaste.call(plugin, view, event, slice)
              : false
          }
        }
      })
    })
  }
})
