// Composes Native Chat Markdown extensions (file destinations, mentions, item links, conversation links).

import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import type { ChatPeople } from '#shared/connectors/slack-mention-tokens'
import { remarkCodexFileCitations } from '#shared/markdown/remark-codex-file-citations'
import { rehypeChatEmojiShortcodes } from '#shared/markdown/rehype-chat-emoji-shortcodes'
import { createNativeChatMentionExtension } from '../native-chat-markdown-mentions'
import { createNativeChatConversationLinkExtension } from './native-chat-markdown-conversation-links'
import {
  NATIVE_CHAT_PREVIEWED_LINK_PROPERTY,
  remarkNativeChatFileDestinations
} from './native-chat-markdown-file-destinations'
import { createNativeChatItemLinkExtension } from './native-chat-markdown-item-links'

const NO_NAMES: readonly string[] = []

/** Every chat surface rewrites `file:` destinations before sanitize can drop them. */
export function withNativeChatMarkdownExtensions(
  visualExtension: CommentMarkdownExtension | undefined,
  mentionNames: readonly string[] | null,
  everyone = true,
  slackMentions = false,
  slackPeople: ChatPeople | null = null
): CommentMarkdownExtension {
  const names = mentionNames ?? (slackMentions || slackPeople ? NO_NAMES : null)
  const mentions = names
    ? createNativeChatMentionExtension(
        names,
        everyone && names.length > 0,
        slackMentions,
        slackPeople
      )
    : null
  // Mentions draw their spans over a visual's, as the merge below already lets them.
  const items = createNativeChatItemLinkExtension(
    mentions?.components.span ?? visualExtension?.components.span
  )
  const conversations = createNativeChatConversationLinkExtension(items.components.span)
  return {
    remarkPlugins: [
      ...(visualExtension?.remarkPlugins ?? []),
      remarkCodexFileCitations,
      remarkNativeChatFileDestinations,
      ...(mentions?.remarkPlugins ?? []),
      ...items.remarkPlugins,
      ...conversations.remarkPlugins
    ],
    rehypePlugins: [...(visualExtension?.rehypePlugins ?? []), rehypeChatEmojiShortcodes],
    extraFlowSyntaxMarkers: visualExtension?.remarkPlugins.length
      ? visualExtension.extraFlowSyntaxMarkers
      : [],
    sanitizeAttributes: {
      ...visualExtension?.sanitizeAttributes,
      ...mentions?.sanitizeAttributes,
      a: [NATIVE_CHAT_PREVIEWED_LINK_PROPERTY, 'dataGithubRef'],
      span: [
        'dataNativeChatFileText',
        ...(visualExtension?.sanitizeAttributes.span ?? []),
        ...(mentions?.sanitizeAttributes.span ?? []),
        ...(items.sanitizeAttributes.span ?? []),
        ...(conversations.sanitizeAttributes.span ?? [])
      ]
    },
    components: {
      ...visualExtension?.components,
      ...mentions?.components,
      ...items.components,
      ...conversations.components
    }
  }
}
