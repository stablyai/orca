import { useCallback, type RefObject } from 'react'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { routeNativeChatHref } from '../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatLinkContextResolver } from '../native-chat/pane/actions/native-chat-context-menu-target'
import type { NativeChatFileLinkContext } from '../native-chat/links/actions/native-chat-file-link-context'
import { selectBotGroupTurnFileContext } from './BotGroupTranscriptOwner'

/** What a member turn needs to send its links through the room's one popover. */
export type BotGroupRoomLinks = {
  /** The room's own handler: web links open from the room's tab, whoever wrote them. */
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
  request: (request: LinkActionRequest) => void
  rootRef: RefObject<HTMLElement | null>
}

export function resolveBotGroupTurnLinkContext(
  fileContexts: ReadonlyMap<string, { fileLinkContext: NativeChatFileLinkContext } | null>,
  sessionId: string | null | undefined,
  botId: string | null | undefined
): NativeChatFileLinkContext | null {
  return selectBotGroupTurnFileContext(fileContexts, sessionId, botId)?.fileLinkContext ?? null
}

/** A member's file paths are relative to that bot's folder; everything else belongs to the room. */
export function useBotGroupLinkContextFor(
  fileContexts: ReadonlyMap<string, { fileLinkContext: NativeChatFileLinkContext } | null>,
  roomContext: NativeChatFileLinkContext | null
): NativeChatLinkContextResolver {
  return useCallback<NativeChatLinkContextResolver>(
    (href, link) => {
      const turnSection =
        routeNativeChatHref(href).kind === 'file' ? link.closest('[data-group-bot]') : null
      if (!turnSection) {
        return roomContext
      }
      const sessionId = turnSection.getAttribute('data-group-session')
      const botId = turnSection.getAttribute('data-group-bot')
      return resolveBotGroupTurnLinkContext(fileContexts, sessionId, botId)
    },
    [fileContexts, roomContext]
  )
}
