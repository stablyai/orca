// An agent's `[words](orca://chat/<id>)` or `[words](orca://dispatch/<id>)`: the words open that chat.
import type { ComponentPropsWithoutRef, ElementType, ReactNode } from 'react'
import type { ExtraProps } from 'react-markdown'
import { openOrcaChatLink } from '@/lib/agent-session/open/open-orca-chat-link'
import {
  isOrcaChatLinkLike,
  parseOrcaChatLink
} from '../../../../../shared/native-chat/links/orca-chat-link'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

// Sanitize drops `orca:` hrefs, so the target rides a span, as an item link's number does.
export const CHAT_LINK_PROPERTY = 'dataOrcaChatLink'

type MarkdownNode = {
  type: string
  url?: string
  identifier?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

/** Each label's first definition, as CommonMark resolves `[words][label]`. */
function definitionsIn(node: MarkdownNode, found = new Map<string, string>()): Map<string, string> {
  const label = node.type === 'definition' ? node.identifier?.toUpperCase() : undefined
  if (label !== undefined && node.url !== undefined && !found.has(label)) {
    found.set(label, node.url)
  }
  node.children?.forEach((child) => definitionsIn(child, found))
  return found
}

export function markChatLinks(tree: MarkdownNode): void {
  mark(tree, definitionsIn(tree))
}

function mark(node: MarkdownNode, definitions: Map<string, string>): void {
  for (const child of node.children ?? []) {
    const url =
      child.type === 'link'
        ? child.url
        : child.type === 'linkReference'
          ? definitions.get(child.identifier?.toUpperCase() ?? '')
          : undefined
    if (url !== undefined && isOrcaChatLinkLike(url)) {
      child.data = {
        hName: 'span',
        hProperties: parseOrcaChatLink(url) ? { [CHAT_LINK_PROPERTY]: url } : {}
      }
    } else {
      mark(child, definitions)
    }
  }
}

const LOCAL_TARGET = { kind: 'local' } as const

function ChatLink({ link, children }: { link: string; children: ReactNode }) {
  const chatHost = useNativeChatVisualOwner()?.target
  // Outside an agent chat's transcript only the link itself can say which host the id is on.
  const target = chatHost ?? (parseOrcaChatLink(link)?.host ? LOCAL_TARGET : undefined)
  if (!target) {
    return <>{children}</>
  }
  const open = () => void openOrcaChatLink(link, target)
  return (
    <a
      role="link"
      tabIndex={0}
      // The words can say anything, so hover shows the target.
      title={link}
      className="cursor-pointer underline"
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          open()
        }
      }}
    >
      {children}
    </a>
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Draws the spans `markChatLinks` made; `Span` draws every other one. */
export function withChatLinkSpans(Span: ElementType) {
  return function ChatLinkSpan({
    'data-orca-chat-link': link,
    ...props
  }: SpanProps & { 'data-orca-chat-link'?: string }): React.JSX.Element {
    // Raw HTML can carry the attribute too, so it is read as strictly as the link was.
    return link !== undefined && parseOrcaChatLink(link) ? (
      <ChatLink link={link}>{props.children}</ChatLink>
    ) : (
      <Span {...props} />
    )
  }
}
