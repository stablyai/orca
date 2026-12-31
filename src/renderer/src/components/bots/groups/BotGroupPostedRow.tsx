import { useContext, useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotGroupMemberProviders, type BotGroupMemberFiles } from './BotGroupMemberProviders'
import { BotGroupPostActions, BotGroupPostMarks } from './BotGroupPostTools'
import { BotGroupMarksContext } from './use-bot-group-marks'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import { botGroupPostLandedProps } from './use-bot-group-post-landing'

/** A bot's own post, sent outside any reply. */
export function BotGroupPostedRow({
  message,
  landed,
  hostId,
  files,
  roomLinks,
  tabId,
  isVisible,
  scrollMessageToTop
}: {
  message: BotGroupMessage
  landed?: boolean
  hostId: BotGroup['hostId']
  /** The writer's own folder. */
  files: BotGroupMemberFiles
  roomLinks: BotGroupRoomLinks
  tabId: string
  isVisible: boolean
  scrollMessageToTop: (row: HTMLElement) => void
}): React.JSX.Element {
  const author = message.author.kind === 'bot' ? message.author : null
  const bot = useBots().find((entry) => entry.id === author?.id && entry.hostId === hostId)
  const edit = useContext(BotGroupMarksContext)?.byPost.get(message.id)?.edit?.text
  const row = useMemo<NativeChatMessage>(
    () => ({
      id: message.id,
      role: 'assistant',
      blocks: [{ type: 'text', text: edit ?? message.text }],
      timestamp: message.createdAt,
      source: 'transcript'
    }),
    [message.id, message.text, message.createdAt, edit]
  )
  return (
    <section
      data-group-posted={message.id}
      data-group-bot={author?.id}
      {...botGroupPostLandedProps(landed, 'space-y-2')}
    >
      <div className="flex items-center gap-2">
        {bot ? <BotAvatar bot={bot} className="size-6 shrink-0 rounded-md text-xs" /> : null}
        <span className="min-w-0 flex-1 truncate text-sm text-chat-foreground">{author?.name}</span>
        <BotGroupPostActions postId={message.id} />
      </div>
      <BotGroupMemberProviders {...{ files, roomLinks, tabId, isVisible }}>
        <MessageRow
          message={row}
          expandSignal={false}
          endsResponse
          runtimeContext={files?.runtimeContext ?? null}
          onScrollMessageToTop={scrollMessageToTop}
        />
      </BotGroupMemberProviders>
      <BotGroupPostMarks postId={message.id} />
    </section>
  )
}
