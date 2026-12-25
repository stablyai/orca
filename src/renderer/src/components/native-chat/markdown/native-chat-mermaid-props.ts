import type { ComponentProps } from 'react'
import type CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { renderNativeChatFindDrawnSource } from '../viewport/find/NativeChatFindDrawnSource'
import { NativeChatMermaidFold } from './NativeChatMermaidFold'

/** How a chat message draws its diagrams: folded when tall, with the source under them for Find. */
export const NATIVE_CHAT_MERMAID_PROPS: Pick<
  ComponentProps<typeof CommentMarkdown>,
  'renderDrawnMermaidSource' | 'mermaidFrame'
> = {
  renderDrawnMermaidSource: renderNativeChatFindDrawnSource,
  mermaidFrame: NativeChatMermaidFold
}
