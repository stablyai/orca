import { ListItem } from '@tiptap/extension-list'
import {
  indentFirstBlock,
  ListLeadingBlock,
  NESTED_LIST_ITEM_CONTENT,
  unwrapLeadingBlock
} from './rich-markdown-list-leading-block'

const baseParseMarkdown = ListItem.config.parseMarkdown
const baseRenderMarkdown = ListItem.config.renderMarkdown

const DASH_ONLY_FIRST_LINE = /^-[- ]*(?:\n|$)/

const LEADING_BLOCKS = new Set(['code', 'heading', 'list', 'taskList', 'hr', 'blockquote'])

export const RichMarkdownListItem = ListItem.extend({
  content: NESTED_LIST_ITEM_CONTENT,
  addExtensions() {
    return [...(this.parent?.() ?? []), ListLeadingBlock]
  },
  parseMarkdown: (token, helpers) => {
    const first = token.tokens?.[0]?.type
    const blockFirst = first !== undefined && LEADING_BLOCKS.has(first)
    let tokens = token.tokens
    if (first === 'space') {
      tokens = tokens?.slice(1)
    } else if (first !== 'text' && first !== 'paragraph') {
      // Reference definitions are resolved separately and can change containers when reindented.
      if (!blockFirst || tokens?.some((t) => t.type === 'def')) {
        return baseParseMarkdown?.(token, helpers) ?? []
      }
    }
    // A tight list uses text tokens for prose after a block. Tiptap only wraps the first one.
    if (tokens && tokens.length > 1 && tokens.some((child) => child.type === 'text')) {
      tokens = tokens.map((child) =>
        child.type === 'text' ? { ...child, type: 'paragraph' } : child
      )
    }
    if (!blockFirst && tokens === token.tokens) {
      return baseParseMarkdown?.(token, helpers) ?? []
    }
    const parsed =
      baseParseMarkdown?.(tokens === token.tokens ? token : { ...token, tokens }, helpers) ?? []
    if (Array.isArray(parsed) || !('type' in parsed) || parsed.content?.[0]?.type === 'paragraph') {
      return parsed
    }
    if (!blockFirst) {
      return { ...parsed, content: [{ type: 'paragraph', content: [] }, ...(parsed.content ?? [])] }
    }
    const [block, ...rest] = parsed.content ?? []
    if (!block) {
      return parsed
    }
    return {
      ...parsed,
      content: [
        { type: ListLeadingBlock.name, attrs: { blockFirst: true }, content: [block] },
        ...rest
      ]
    }
  },
  renderMarkdown: (node, helpers, context) => {
    const { renderChild } = helpers
    if (!baseRenderMarkdown || !renderChild) {
      return baseRenderMarkdown?.(node, helpers, context) ?? ''
    }
    const unwrapped = unwrapLeadingBlock(node)
    const orderedBlock = unwrapped !== node && context.parentType === 'orderedList'
    const item = orderedBlock
      ? { ...unwrapped, content: [{ type: 'paragraph' }, ...(unwrapped.content ?? [])] }
      : unwrapped
    const renderItemChild: typeof renderChild = (child, index) => {
      if (orderedBlock && index === 1 && child.type === 'horizontalRule') {
        return '***'
      }
      const markdown = renderChild(child, index)
      const previous = item.content?.[index - 1]
      // Why: directly under text, an empty bullet's `- ` or a `---` rule is a setext underline that makes the text a heading.
      return previous?.type === 'paragraph' &&
        previous.content?.length &&
        DASH_ONLY_FIRST_LINE.test(markdown)
        ? `\n${markdown}`
        : markdown
    }
    const renderer = item === node || orderedBlock ? helpers : indentFirstBlock(item, helpers)
    return baseRenderMarkdown(item, { ...renderer, renderChild: renderItemChild }, context)
  }
})
