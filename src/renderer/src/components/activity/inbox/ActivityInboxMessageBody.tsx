// A message's Markdown in full, its links opening as chat's do and its file paths on its workspace's computer.
import { useRef } from 'react'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { BotItemClampedText } from '@/components/bots/items/comments/BotItemClampedText'
import { useBotItemLinkHost } from '@/components/bots/items/links/bot-item-link-opened'
import { NativeChatFileLinkExistenceContext } from '@/components/native-chat/links/actions/native-chat-file-link-existence'
import {
  NativeChatLinkActionRequestContext,
  NativeChatLinkClickContext
} from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { useNativeChatTabFileLinkExistence } from '@/components/native-chat/links/actions/use-native-chat-file-link-existence'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useOwnerMessageFileLinkContext } from './owner-message-file-links'

export function ActivityInboxMessageBody({
  text,
  worktreeId,
  hostId,
  markdownClassName,
  cut,
  onToggle
}: {
  text: string
  worktreeId: string | null
  hostId: ExecutionHostId | null
  markdownClassName?: string
  /** The text is only the start of a longer one. */
  cut?: boolean
  onToggle?: () => void
}): React.JSX.Element {
  const pane = useRef<HTMLDivElement | null>(null)
  const fileLinkContext = useOwnerMessageFileLinkContext(worktreeId, hostId)
  // Paths are checked, and read as Windows paths or not, on the workspace's own host.
  const existence = useNativeChatTabFileLinkExistence(fileLinkContext)
  const links = useBotItemLinkHost(fileLinkContext, pane)
  return (
    <div ref={pane} {...links.paneProps}>
      <NativeChatFileLinkExistenceContext value={existence}>
        <NativeChatLinkClickContext value={links.onLinkClick}>
          <NativeChatLinkActionRequestContext value={links.linkActionHost}>
            <BotItemClampedText
              text={text}
              clampClassName="max-h-60"
              clampLines={12}
              markdownClassName={markdownClassName}
              cut={cut}
              onToggle={onToggle}
            />
          </NativeChatLinkActionRequestContext>
        </NativeChatLinkClickContext>
      </NativeChatFileLinkExistenceContext>
      <LinkActionPopover
        request={links.linkActionRequest}
        onClose={links.closeLinkActions}
        onOpenSettings={links.onOpenSettings}
      />
    </div>
  )
}
