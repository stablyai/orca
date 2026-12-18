import type { FileLinkActions } from '@/components/terminal-pane/links/files/terminal-file-link-actions'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { nativeChatLinkActions } from '../../links/actions/native-chat-link-target-actions'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { readNativeChatQuotableSelection } from '../../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import type { NativeChatReplySource } from '../../composer/reply/native-chat-reply-context'

export type NativeChatContextMenuTarget = {
  /** The selection the "Add to chat" offer would quote. */
  quoteText: string | null
  /** Opens a search for that selection the way a link in this chat opens. */
  openSearch: ((url: string) => void) | null
  link: FileLinkActions | null
  codeText: string | null
  messageText: string | null
  rewindItemId: string | null
  /** A message of the owner's posted to the chat's Slack thread, which Delete from Slack takes back. */
  slackPostedItemId: string | null
  /** The message a Reply would answer, and where in the chat it was right-clicked. */
  replyTo: { source: NativeChatReplySource; from: Element } | null
}

export const noNativeChatContextMenuTarget: NativeChatContextMenuTarget = {
  quoteText: null,
  openSearch: null,
  link: null,
  codeText: null,
  messageText: null,
  rewindItemId: null,
  slackPostedItemId: null,
  replyTo: null
}

export type NativeChatLinkContextResolver = (
  href: string,
  link: Element
) => NativeChatFileLinkContext | null

export type NativeChatContextMenuTargetSources = {
  root: HTMLElement | null
  composer: Pick<NativeChatComposerHandle, 'acceptsText'> | null
  messageList: Partial<
    Pick<NativeChatMessageListHandle, 'messageCopyText' | 'messageReplyBot'>
  > | null
  linkContext: NativeChatFileLinkContext | null | NativeChatLinkContextResolver
}

/** Rows mark themselves with ids only; their text comes from the transcript the rows draw. */
export function readNativeChatContextMenuTarget(
  target: EventTarget | null,
  { root, composer, messageList, linkContext }: NativeChatContextMenuTargetSources
): NativeChatContextMenuTarget {
  const element = target instanceof Element ? target : null
  const quotable = root && composer?.acceptsText() ? readNativeChatQuotableSelection(root) : null
  // The attribute, not the resolved `href` property, which rewrites chat file links into page URLs.
  const link = element?.closest('a[href], [data-native-chat-link-href]')
  const href = link?.getAttribute('data-native-chat-link-href') ?? link?.getAttribute('href')
  // Stop at the fold before reaching its outer row's first-message navigation anchor.
  const messageRow = element?.closest(
    '[data-native-chat-message-id], [data-native-chat-bot-fold-member], [data-native-chat-bot-fold]'
  )
  const messageId =
    messageRow?.getAttribute('data-native-chat-message-id') ??
    messageRow?.getAttribute('data-native-chat-bot-fold-member')
  const author = messageRow?.getAttribute('data-native-chat-message-author')
  const messageText = (messageId && messageList?.messageCopyText?.(messageId)) || null
  return {
    quoteText: quotable?.text ?? null,
    openSearch:
      quotable && root
        ? (url) => {
            const context = typeof linkContext === 'function' ? linkContext(url, root) : linkContext
            // The Open links setting and the chat's host decide where it opens.
            const open = nativeChatLinkActions(url, context)?.primary
            void (open ? open.run() : openOwnedHttpLink(url, { sourceOwner: { kind: 'local' } }))
          }
        : null,
    link:
      href && link
        ? nativeChatLinkActions(
            href,
            typeof linkContext === 'function' ? linkContext(href, link) : linkContext
          )
        : null,
    codeText:
      element
        ?.closest('[data-native-chat-code-block]')
        ?.querySelector('[data-native-chat-code-content]')?.textContent || null,
    messageText,
    rewindItemId:
      element
        ?.closest('[data-native-chat-rewind-item]')
        ?.getAttribute('data-native-chat-rewind-item') ?? null,
    slackPostedItemId:
      element
        ?.closest('[data-native-chat-slack-posted]')
        ?.getAttribute('data-native-chat-slack-posted') ?? null,
    replyTo:
      element &&
      messageId &&
      messageText &&
      (author === 'agent' || author === 'user') &&
      // A subagent's own messages are not this chat's to reply to.
      !element.closest('[data-native-chat-subagent-view]') &&
      // A sending or not-sent row's id goes away once it settles; its own Reply is hidden too.
      !messageRow?.hasAttribute('data-native-chat-reply-unavailable')
        ? {
            source: {
              messageId,
              author,
              text: messageText,
              ...(author === 'agent' ? messageList?.messageReplyBot?.(messageId) : null)
            },
            from: element
          }
        : null
  }
}
