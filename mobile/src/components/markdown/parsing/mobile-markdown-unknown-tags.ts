import { commentMarkdownAllowedTagNames } from '../../../../../src/shared/markdown/comment-markdown-allowed-tag-names'
import {
  escapeHtmlText,
  remarkUnknownHtmlAsText
} from '../../../../../src/shared/markdown/comment-markdown-unknown-html-as-text'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { protectMarkdownCode, restoreMarkdownCode } from './mobile-markdown-preview-html'

type HtmlNode = { type: string; value?: string; children?: HtmlNode[] }

const showUnknownTags = remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames)()

function placeHtml(token: Token, siblings: HtmlNode[]) {
  // Code in an HTML block is drawn as code, where an escaped bracket would show.
  const { protectedText, ...code } = protectMarkdownCode(token.content)
  const node = { type: 'html', value: protectedText }
  return { token, node, siblings, index: siblings.push(node) - 1, code }
}

/** Escapes the tags desktop chat shows as typed (`<Modal />`), so the README clean-up keeps them. */
export function escapeUnknownTags(tokens: readonly Token[]): readonly Token[] {
  const blocks: HtmlNode[] = []
  const places = tokens.flatMap((token) => {
    if (token.type === 'html_block') {
      return [placeHtml(token, blocks)]
    }
    const tags = token.children?.filter((child) => child.type === 'html_inline') ?? []
    const paragraph: HtmlNode[] = []
    blocks.push({ type: 'paragraph', children: paragraph })
    return tags.map((tag) => placeHtml(tag, paragraph))
  })
  showUnknownTags({ type: 'root', children: blocks })
  for (const { token, node, siblings, index, code } of places) {
    const html = siblings[index] === node ? node.value : escapeHtmlText(node.value)
    token.content = restoreMarkdownCode(html, code.codeSpans, code.placeholderPrefix)
  }
  return tokens
}
