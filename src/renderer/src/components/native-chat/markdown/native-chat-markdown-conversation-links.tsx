// Antigravity `[label](conversation://<id>)` links in Native Chat: opens a known subagent in the
// pane's native subagent sheet (or closes the sheet back to the root conversation). Unmatched IDs
// stay plain words so no dead links are drawn.

import {
  createContext,
  useContext,
  type ComponentPropsWithoutRef,
  type ElementType,
  type KeyboardEvent
} from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  parseNativeChatConversationLink,
  resolveNativeChatConversationTarget
} from '../../../../../shared/native-chat/links/native-chat-conversation-link'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'

// Hast property sanitize must let through to the span renderer.
const CONVERSATION_PROPERTY = 'dataOrcaConversation'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markConversationLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const id = child.type === 'link' ? parseNativeChatConversationLink(child.url) : null
    if (id === null) {
      markConversationLinks(child)
      continue
    }
    child.data = { hName: 'span', hProperties: { [CONVERSATION_PROPERTY]: id } }
  }
}

export type NativeChatConversationLinkScope = {
  paneKey: string
  open: (agentId: string | null) => void
  subagentRoster?: StructuredAgentSubagentRoster
}

export const NativeChatConversationLinkContext =
  createContext<NativeChatConversationLinkScope | null>(null)

const selectProviderSessionId = (entry: AgentStatusEntry | undefined): string | null =>
  entry?.providerSession?.id ?? null

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Conversation links; `span` chains over earlier span renderers (items, mentions, visuals). */
export function createNativeChatConversationLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'

  function ConversationLink({
    conversationId,
    children
  }: {
    conversationId: string
    children: React.ReactNode
  }) {
    const scope = useContext(NativeChatConversationLinkContext)
    const inSheet = useContext(NativeChatInSubagentSheet)
    const rootConversationId = useAgentStatusSelector(
      scope && inSheet ? scope.paneKey : null,
      selectProviderSessionId
    )
    const target = scope
      ? resolveNativeChatConversationTarget(
          conversationId,
          scope.subagentRoster,
          rootConversationId,
          inSheet
        )
      : null
    if (!scope || !target) {
      return <>{children}</>
    }
    const open = (): void => {
      scope.open(target.kind === 'subagent' ? target.agentId : null)
    }
    return (
      <a
        role="link"
        tabIndex={0}
        className="cursor-pointer underline"
        onClick={open}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            open()
          }
        }}
      >
        {children}
      </a>
    )
  }

  function ConversationLinkSpan({
    node: _node,
    'data-orca-conversation': rawId,
    ...props
  }: SpanProps & { 'data-orca-conversation'?: string }): React.JSX.Element {
    const conversationId =
      rawId === undefined ? null : parseNativeChatConversationLink(`conversation://${rawId}`)
    return conversationId === null ? (
      <Span {...props} />
    ) : (
      <ConversationLink conversationId={conversationId}>{props.children}</ConversationLink>
    )
  }

  return {
    remarkPlugins: [() => markConversationLinks],
    sanitizeAttributes: { span: [CONVERSATION_PROPERTY] },
    components: { span: ConversationLinkSpan }
  }
}
