import { useCallback, useMemo, type RefObject } from 'react'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { routeNativeChatHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatLinkContextResolver } from '../../native-chat/pane/actions/native-chat-context-menu-target'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick
} from '../../native-chat/links/actions/use-native-chat-file-link-click'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'

/** What a member turn needs to send its links through the room's one popover. */
export type BotGroupRoomLinks = {
  /** The room's own handler: web links open from the room's tab, whoever wrote them. */
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
  request: (request: LinkActionRequest) => void
  rootRef: RefObject<HTMLElement | null>
  /** Goes to the post or the turn an answer replies to. */
  openQuestion?: (messageId: string, focus: boolean) => void
}

/** The links in one bot's words: its file paths resolve in its own folder; web links open from the room's tab. */
export function useBotGroupMemberLinks(
  fileLinkContext: NativeChatFileLinkContext | null,
  { onLinkClick: openRoomLink, request, rootRef }: BotGroupRoomLinks
) {
  const openFileLink = useNativeChatFileLinkClick(fileLinkContext, request, rootRef)
  const openFile = useNativeChatExplicitFileOpener(fileLinkContext)
  const onLinkClick = useCallback<CommentMarkdownLinkClickHandler>(
    (event, href) =>
      (routeNativeChatHref(href).kind === 'file' ? openFileLink : openRoomLink)?.(event, href),
    [openFileLink, openRoomLink]
  )
  return useMemo(() => ({ onLinkClick, openFile }), [onLinkClick, openFile])
}

/** A member's file paths are relative to that bot's folder; everything else belongs to the room. */
export function useBotGroupLinkContextFor(
  fileContexts: ReadonlyMap<string, { fileLinkContext: NativeChatFileLinkContext }>,
  roomContext: NativeChatFileLinkContext | null
): NativeChatLinkContextResolver {
  return useCallback<NativeChatLinkContextResolver>(
    (href, link) => {
      const botId =
        routeNativeChatHref(href).kind === 'file'
          ? link.closest('[data-group-bot]')?.getAttribute('data-group-bot')
          : null
      return botId ? (fileContexts.get(botId)?.fileLinkContext ?? null) : roomContext
    },
    [fileContexts, roomContext]
  )
}
