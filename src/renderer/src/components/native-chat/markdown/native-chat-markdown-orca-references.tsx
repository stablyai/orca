// Agents, chats, bots and bot items an agent points at, as a link or as the bare address in its words.
import type { ComponentPropsWithoutRef, ElementType } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { openBotLinkItem } from '@/lib/bot-link-open'
import {
  parseOrcaReference,
  splitOrcaReferences
} from '../../../../../shared/native-chat/references/orca-reference-links'
import { createNativeChatItemLinkExtension } from './native-chat-markdown-item-links'
import { linkText } from '../links/references/native-chat-link-text'
import { NativeChatAgentPill } from '../links/references/NativeChatAgentPill'
import { NativeChatBotPill, useReferencedBot } from '../links/references/NativeChatBotPill'
import { NativeChatItemPill } from '../links/references/NativeChatItemPill'

// Hast property sanitize must let through to the span renderer, which reads it again from scratch.
const REFERENCE_PROPERTY = 'dataOrcaReference'
const SKIPPED = new Set(['code', 'inlineCode', 'html', 'math', 'inlineMath'])

type MarkdownNode = {
  type: string
  value?: string
  url?: string
  identifier?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

const referenceData = (target: string): MarkdownNode['data'] => ({
  hName: 'span',
  hProperties: { [REFERENCE_PROPERTY]: target }
})

/** Orca destinations of `[label]: orca://…` definitions, by identifier, for `[words][label]`. */
function orcaDefinitions(
  node: MarkdownNode,
  found = new Map<string, string>()
): Map<string, string> {
  if (node.type === 'definition' && node.identifier && parseOrcaReference(node.url)) {
    const identifier = node.identifier.toUpperCase()
    if (!found.has(identifier)) {
      found.set(identifier, node.url ?? '')
    }
  }
  for (const child of node.children ?? []) {
    orcaDefinitions(child, found)
  }
  return found
}

function markReferences(node: MarkdownNode, definitions: Map<string, string>): void {
  if (SKIPPED.has(node.type) || !node.children) {
    return
  }
  node.children = node.children.flatMap((child) => {
    const target =
      child.type === 'link'
        ? child.url
        : child.type === 'linkReference'
          ? definitions.get(child.identifier?.toUpperCase() ?? '')
          : undefined
    if (child.type === 'link' || child.type === 'linkReference') {
      // Never into a link's words: a pill there would be a link inside a link.
      if (!child.data && target && parseOrcaReference(target)) {
        child.data = referenceData(target)
      }
      return [child]
    }
    const parts =
      child.type === 'text' && !child.data ? splitOrcaReferences(child.value ?? '') : null
    if (!parts) {
      markReferences(child, definitions)
      return [child]
    }
    return parts.map(({ text, reference }): MarkdownNode => ({
      type: 'text',
      value: text,
      ...(reference ? { data: referenceData(text) } : {})
    }))
  })
}

function OrcaReferencePill({
  target,
  text,
  children
}: {
  target: string
  text: string
  children: React.ReactNode
}): React.ReactNode {
  const reference = parseOrcaReference(target)
  switch (reference?.kind) {
    case 'agent':
      return (
        <NativeChatAgentPill reference={reference} text={text}>
          {children}
        </NativeChatAgentPill>
      )
    case 'bot':
      return (
        <NativeChatBotPill reference={reference} text={text}>
          {children}
        </NativeChatBotPill>
      )
    case 'bot-item':
      return (
        <LinkedBotItemPill botId={reference.botId} number={reference.number} text={text}>
          {children}
        </LinkedBotItemPill>
      )
    case undefined:
      return children
  }
}

function LinkedBotItemPill({
  botId,
  number,
  ...shown
}: {
  botId: string
  number: number
  text: string
  children: React.ReactNode
}): React.JSX.Element {
  const home = useReferencedBot(botId)
  return (
    <NativeChatItemPill
      {...shown}
      home={home}
      number={number}
      onOpen={() => void openBotLinkItem(botId, number, home ?? undefined)}
    />
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Links to agents, bots and their items as pills, `item:<n>` links included; `span` draws every
 *  other span. */
export function createNativeChatOrcaLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const items = createNativeChatItemLinkExtension(span)
  const Span: ElementType = items.components.span ?? 'span'
  function ReferenceSpan({
    node,
    'data-orca-reference': target,
    ...props
  }: SpanProps & { 'data-orca-reference'?: string }): React.JSX.Element {
    return target === undefined ? (
      <Span node={node} {...props} />
    ) : (
      <OrcaReferencePill target={target} text={linkText(node)}>
        {props.children}
      </OrcaReferencePill>
    )
  }
  return {
    remarkPlugins: [
      ...items.remarkPlugins,
      () => (tree: MarkdownNode) => markReferences(tree, orcaDefinitions(tree))
    ],
    sanitizeAttributes: {
      span: [...(items.sanitizeAttributes.span ?? []), REFERENCE_PROPERTY]
    },
    components: { span: ReferenceSpan }
  }
}
