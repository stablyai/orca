import MarkdownIt from 'markdown-it'
import cjkFriendly from 'markdown-it-cjk-friendly'
import footnote from 'markdown-it-footnote'
import type { AlignType, Image, Parent, PhrasingContent, Root, RootContent, Table } from 'mdast'
import { forEachGitHubCallout } from '../../../../../src/shared/github/markdown/github-callouts'
import {
  CLAUDE_INSIGHT_TITLE,
  takeClaudeInsightHeading
} from '../../../../../src/shared/markdown/claude-insight-quotes'
import { codeNode, type Token } from '../blocks/mobile-markdown-code-nodes'
import { inlineTagNode, inlineTagPairs } from './mobile-markdown-inline-html'
import { numberChatListItem, readTaskMarker } from './mobile-markdown-list-item-markers'
import { pushText } from './mobile-markdown-plain-text'
import { appendHtmlBlock, noteInlineHtml, popContainer } from '../blocks/mobile-markdown-details'
import { mobileMarkdownMath, type MathEnv } from '../math/mobile-markdown-math'
import {
  displayFormulas,
  inlineMathNode,
  mathBlockNode,
  mathFenceNode,
  withoutMath
} from '../math/mobile-markdown-math-nodes'
import { htmlPieces, restoreImageTokens } from './mobile-markdown-html-images'
import { normalizeHtmlPiece } from './mobile-markdown-html-indentation'
import { normalizeMobileMarkdownPreviewHtml } from './mobile-markdown-preview-html'
import {
  appendLiteralPath,
  configureProseLinkify,
  keepUrlSuffix
} from './markdown-linkify-prose-boundary'
import { mobileMarkdownUnknownTags, splitTagLines, showTags } from './mobile-markdown-unknown-tags'
import { mobileMarkdownGitHubStrikethrough } from './mobile-markdown-strikethrough'
import { mobileMarkdownCodexFileCitations } from './mobile-markdown-codex-file-citations'
import { mobileMarkdownBotLabels } from './mobile-markdown-mentions'
import { mobileMarkdownWindowsPaths } from './mobile-markdown-windows-paths'
import { withLastBlockClosed, type MarkdownRead } from './mobile-markdown-forming-tail'

// Like desktop and GitHub, support only reference-style footnotes. Pandoc's ^[...] eats regex classes like ^[0-9] and x^[2].
const markdown = new MarkdownIt({ html: true, linkify: true })
  .use(footnote)
  .disable('footnote_inline')
  .use(cjkFriendly)
  .use(mobileMarkdownMath)
  .use(mobileMarkdownBotLabels)
  .use(mobileMarkdownWindowsPaths)
  .use(mobileMarkdownCodexFileCitations)
  .use(mobileMarkdownUnknownTags)
  .use(mobileMarkdownGitHubStrikethrough)
// Every href parses as a link, file: included; routeMarkdownHref decides what a tap opens.
markdown.validateLink = () => true
const decodeLinkText = markdown.normalizeLinkText
// A bare web address reads as typed: decoded, `%20` is a space and `%0A` breaks the line.
markdown.normalizeLinkText = (url) => (/^https?:/i.test(url) ? url : decodeLinkText(url))
configureProseLinkify(markdown)

const LINE_BREAK_TAG = /^<br\s*\/?>$/i
const HEADING_DEPTHS = [1, 2, 3, 4, 5, 6] as const
/** Parents that hold blocks; any other parent holds inline content. */
const BLOCK_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition', 'details'])
const CLOSING_TOKENS = new Set([
  'paragraph_close',
  'heading_close',
  'blockquote_close',
  'bullet_list_close',
  'ordered_list_close',
  'list_item_close',
  'table_close',
  'tr_close',
  'th_close',
  'td_close',
  'footnote_close'
])

/** Inline tokens up to `close`, and the index of that closing token. */
function phrasing(
  tokens: readonly Token[],
  start: number,
  close?: string
): { nodes: PhrasingContent[]; next: number } {
  const nodes: PhrasingContent[] = []
  let index = start
  while (index < tokens.length && tokens[index]!.type !== close) {
    const token = tokens[index]!
    index += 1
    if (token.type === 'text') {
      pushText(nodes, keepUrlSuffix(tokens, index - 1, nodes.at(-1), token.content))
    } else if (token.type === 'softbreak') {
      pushText(nodes, '\n')
    } else if (token.type === 'hardbreak') {
      nodes.push({ type: 'break' })
    } else if (token.type === 'code_inline') {
      nodes.push({ type: 'inlineCode', value: token.content })
    } else if (token.type === 'html_inline') {
      const pair = inlineTagPairs(tokens).get(index - 1)
      if (pair) {
        nodes.push(inlineTagNode(pair, phrasing(tokens.slice(index, pair.close), 0).nodes))
        index = pair.close + 1
      } else {
        nodes.push({ type: 'html', value: token.content })
      }
    } else if (token.type === 'image') {
      nodes.push({ type: 'image', url: token.attrGet('src') ?? '', alt: token.content || null })
    } else if (token.type === 'math_inline') {
      nodes.push(inlineMathNode(token))
    } else if (token.type === 'footnote_ref') {
      const label = String(token.meta?.label ?? '')
      nodes.push({ type: 'footnoteReference', identifier: label, label })
    } else if (token.nesting === 1) {
      const opening = index - 1
      const inner = phrasing(tokens, index, token.type.replace(/_open$/, '_close'))
      index = inner.next + 1
      if (token.markup[0] === '_' && appendLiteralPath(tokens, opening, inner, nodes)) {
        continue
      }
      if (token.type === 'link_open') {
        nodes.push({
          type: 'link',
          url: token.attrGet('href') ?? '',
          children: withoutMath(inner.nodes)
        })
      } else if (token.type === 'strong_open') {
        nodes.push({ type: 'strong', children: inner.nodes })
      } else if (token.type === 'em_open') {
        nodes.push({
          type: 'emphasis',
          children: inner.nodes,
          data: { starred: token.markup === '*' }
        })
      } else if (token.type === 's_open') {
        nodes.push({ type: 'delete', children: inner.nodes })
      } else {
        nodes.push(...inner.nodes)
      }
    }
  }
  return { nodes, next: index }
}

function alignOf(token: Token): AlignType {
  const align = /text-align:\s*(left|right|center)/.exec(token.attrGet('style') ?? '')?.[1]
  return align === 'left' || align === 'right' || align === 'center' ? align : null
}

/** A `<details>` summary's inline HTML and Markdown as spans. */
function summaryPhrasing(html: string, env: MathEnv): PhrasingContent[] {
  // A summary is one line of spans; heading markup in it (`<h3>`) keeps only its text.
  const text = normalizeMobileMarkdownPreviewHtml(html).replace(/^\s*#{1,6}\s+/gm, '')
  return phrasing(markdown.parseInline(text, env)[0]?.children ?? [], 0).nodes
}

function tokenPosition(token: Token) {
  if (!token.map) {
    return undefined
  }
  const [start, end] = token.map
  return { start: { line: start + 1, column: 1 }, end: { line: end, column: 1 } }
}

function withTokenPosition<T extends RootContent>(node: T, token: Token): T {
  const position = tokenPosition(token)
  return position ? { ...node, position } : node
}

function maybeTokenPosition<T extends RootContent>(
  node: T,
  token: Token,
  includePositions: boolean
): T {
  return includePositions ? withTokenPosition(node, token) : node
}

function stripNodePosition<T extends RootContent>(node: T, includePositions: boolean): T {
  if (!includePositions && 'position' in node) {
    delete node.position
  }
  return node
}

/** markdown-it's flat token stream as the mdast tree the renderer draws. */
function toTree(
  tokens: readonly Token[],
  source: string,
  env: MathEnv,
  includePositions = true
): Root {
  const root: Root = { type: 'root', children: [] }
  const lines = source.includes('\r') ? source.split(/\r\n?|\n/) : source.split('\n')
  const stack: Parent[] = [root]
  let table: Table | undefined
  const open = (node: Parent & RootContent, token?: Token): void => {
    const positioned = token ? maybeTokenPosition(node, token, includePositions) : node
    stack.at(-1)!.children.push(positioned)
    stack.push(positioned)
  }
  for (const token of tokens) {
    const parent = stack.at(-1)!
    switch (token.type) {
      case 'paragraph_open':
        open({ type: 'paragraph', children: [] }, token)
        break
      case 'heading_open':
        open(
          {
            type: 'heading',
            depth: HEADING_DEPTHS.find((depth) => token.tag === `h${depth}`) ?? 6,
            children: []
          },
          token
        )
        break
      case 'blockquote_open':
        open({ type: 'blockquote', children: [] }, token)
        break
      case 'bullet_list_open':
      case 'ordered_list_open':
        open(
          {
            type: 'list',
            ordered: token.type === 'ordered_list_open',
            start: Number(token.attrGet('start') ?? 1),
            children: []
          },
          token
        )
        break
      case 'list_item_open':
        open({ type: 'listItem', checked: null, children: [] }, token)
        numberChatListItem(parent, token, env)
        break
      case 'table_open':
        table = maybeTokenPosition(
          { type: 'table', align: [], children: [] },
          token,
          includePositions
        )
        open(table)
        break
      case 'tr_open':
        open({ type: 'tableRow', children: [] })
        break
      case 'th_open':
      case 'td_open':
        if (token.type === 'th_open') {
          table?.align?.push(alignOf(token))
        }
        open({ type: 'tableCell', children: [] })
        break
      case 'footnote_open': {
        const label = String(token.meta?.label ?? '')
        open({ type: 'footnoteDefinition', identifier: label, label, children: [] })
        break
      }
      case 'inline':
        parent.children.push(...phrasing(token.children ?? [], 0).nodes)
        noteInlineHtml(
          (token.children ?? []).flatMap((c) => (c.type === 'html_inline' ? [c.content] : [])),
          stack
        )
        break
      case 'fence':
      case 'code_block':
        parent.children.push(
          stripNodePosition(mathFenceNode(codeNode(token, lines)), includePositions)
        )
        break
      case 'math_block':
        parent.children.push(maybeTokenPosition(mathBlockNode(token), token, includePositions))
        break
      case 'hr':
        parent.children.push({ type: 'thematicBreak' })
        break
      case 'html_block':
        appendHtmlBlock(token.content, stack, open, (html) => summaryPhrasing(html, env))
        break
      default:
        if (CLOSING_TOKENS.has(token.type)) {
          const container = stack.at(-2)
          const closed = popContainer(stack)
          if (closed?.type === 'listItem') {
            readTaskMarker(closed)
          } else if (closed?.type === 'paragraph' && container) {
            displayFormulas(container, closed)
          }
        }
    }
  }
  // GitHub's `> [!NOTE]` alerts, read by desktop's rule while an inline `<br>` is still HTML,
  // not yet a break that would pass for a hard break after the marker.
  forEachGitHubCallout(root, (quote, kind) => {
    quote.data = { ...quote.data, callout: kind }
  })
  if (env.chatMath) {
    for (const node of root.children) {
      if (takeClaudeInsightHeading(node)) {
        node.data = { ...node.data, callout: 'tip', calloutTitle: CLAUDE_INSIGHT_TITLE }
      }
    }
  }
  return root
}

// Clean only parser HTML nodes, never code: blocks become preview Markdown, inline tags become remaining text; nested leftover block HTML stays text.
/** `images`: a document's, collecting every `<img>` to put back once its HTML is Markdown. */
function withoutHtml(parent: Parent, nested: boolean, env: MathEnv, images: Image[] | null): void {
  const inline = !BLOCK_PARENTS.has(parent.type)
  parent.children = parent.children.flatMap((child): RootContent[] => {
    if (child.type !== 'html') {
      if ('children' in child) {
        withoutHtml(child, nested, env, images)
      }
      return [child]
    }
    if (inline && LINE_BREAK_TAG.test(child.value.trim())) {
      return [{ type: 'break' }]
    }
    // An https `<img>` draws as an image with its authored width; the HTML around it as before.
    return htmlPieces(child.value, images).flatMap((piece): RootContent[] => {
      if (typeof piece !== 'string') {
        return inline ? [piece] : [{ type: 'paragraph', children: [piece] }]
      }
      const text = splitTagLines(normalizeHtmlPiece(piece, !inline && !nested, markdown, env))
      if (!text) {
        return []
      }
      if (inline) {
        return [{ type: 'text', value: text }]
      }
      if (nested) {
        return [{ type: 'paragraph', children: [{ type: 'text', value: showTags(text, env) }] }]
      }
      // Reparsed HTML fragments have fragment-relative token maps, not original-source line numbers.
      const blocks = toTree(markdown.parse(text, env), text, env, false)
      withoutHtml(blocks, true, env, images)
      return blocks.children
    })
  })
}

/** Whether `source` parses a GFM table starting at `line` (block rules only, no inline parse). */
function hasBlockTableAt(source: string, line: number): boolean {
  const tokens: Token[] = []
  markdown.block.parse(source, markdown, {}, tokens)
  return tokens.some((token) => token.type === 'table_open' && token.map?.[0] === line)
}

/** `growing`: the text is still arriving, so markup its end leaves open is closed first, instead
 *  of flashing raw markers and half-written links. `chatMath`: chat's `\(` and `\[` math too.
 *  `parsed`: the source's tokens and their env, when the caller has read them already.
 *  `documentImages`: a file's own HTML images, of any source and inside links and headings, stay images. */
export function parseMobileMarkdownTree(
  source: string,
  growing: boolean,
  chatMath = false,
  parsed?: { env: MathEnv; tokens: readonly Token[] },
  documentImages = false
): Root {
  // Each read has its own env: footnotes pile up in one that is parsed into twice.
  const read = (text: string): MarkdownRead => {
    const env: MathEnv = { chatMath }
    return { text, tokens: markdown.parse(text, env), env }
  }
  const typed = parsed ? { text: source, ...parsed } : read(source)
  const { text, tokens, env } = growing ? withLastBlockClosed(typed, hasBlockTableAt, read) : typed
  const root = toTree(tokens, text, env)
  const images: Image[] | null = documentImages ? [] : null
  withoutHtml(root, false, env, images)
  return restoreImageTokens(root, images)
}

/** markdown-it's tokens for the text, as every parse here reads them. */
export const markdownTokens = (source: string, env: MathEnv): Token[] => markdown.parse(source, env)
