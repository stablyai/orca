import type { Element } from 'hast'
import type { Root } from 'mdast'
import { useMemo } from 'react'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { createDocumentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { MarkdownGitHubCallout } from '@/components/comment-markdown/markdown-github-callout'
import { markdownNodeDirection } from '@/components/comment-markdown/markdown-text-direction'
import {
  CLAUDE_INSIGHT_TITLE,
  quoteClaudeInsights,
  takeClaudeInsightHeading
} from '../../../../../shared/markdown/claude-insight-quotes'

const INSIGHT_PROPERTY = 'dataInsight'

/** The content with its insights quoted, and where its fade starts in that content. */
export function useNativeChatInsightQuotes(
  content: string,
  growing: boolean,
  fadeFrom: number | undefined
): { content: string; fadeFrom: number | undefined } {
  const quoted = useMemo(() => quoteClaudeInsights(content, growing), [content, growing])
  return {
    content: quoted,
    fadeFrom:
      fadeFrom === undefined || quoted === content
        ? fadeFrom
        : quoteClaudeInsights(content.slice(0, fadeFrom), true).length
  }
}

function remarkNativeChatInsights(): (tree: Root) => void {
  return (tree) => {
    for (const node of tree.children) {
      if (takeClaudeInsightHeading(node)) {
        node.data = { ...node.data, hProperties: { [INSIGHT_PROPERTY]: true } }
      }
    }
  }
}

const { blockquote: DocumentQuote } = createDocumentCommentMarkdownComponents()

/** A quoted insight draws as a callout, not a quote. */
export function isNativeChatInsightQuote(node: Element | undefined): boolean {
  return node !== undefined && INSIGHT_PROPERTY in node.properties
}

const NativeChatQuote: CommentMarkdownExtension['components']['blockquote'] = (props) => {
  if (isNativeChatInsightQuote(props.node)) {
    return (
      <MarkdownGitHubCallout
        dir={markdownNodeDirection(props.node)}
        kind="tip"
        title={CLAUDE_INSIGHT_TITLE}
        className="my-3 border-s-2 ps-3"
      >
        {props.children}
      </MarkdownGitHubCallout>
    )
  }
  return typeof DocumentQuote === 'function' ? (
    <DocumentQuote {...props} />
  ) : (
    <blockquote>{props.children}</blockquote>
  )
}

/** Document chat text draws each quoted insight as a callout. */
export function withInsightCallouts(base: CommentMarkdownExtension): CommentMarkdownExtension {
  return {
    ...base,
    remarkPlugins: [...base.remarkPlugins, remarkNativeChatInsights],
    sanitizeAttributes: { ...base.sanitizeAttributes, blockquote: [INSIGHT_PROPERTY] },
    components: { ...base.components, blockquote: NativeChatQuote }
  }
}
