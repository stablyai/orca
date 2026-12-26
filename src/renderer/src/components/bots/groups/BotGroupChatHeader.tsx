import { ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupFaces } from '../../../../../shared/bots/groups/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { useBotGroupMembers } from './use-bot-group-members'
import { BotGroupRoomTools } from './BotGroupRoomTools'
import { BotGroupNewThreadMenuItems } from './BotGroupNewThreadMenuItems'
import { BotGroupThreadMenuItems } from './BotGroupThreadMenuItems'
import { useBotGroupRoomTools } from './use-bot-group-marks'

export function BotGroupChatHeader({
  group,
  threadId,
  title,
  searching,
  onSearching
}: {
  group: BotGroup
  threadId: string | undefined
  title: string
  searching: boolean
  onSearching: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(group.hostId)
  const chatsLabel = t('bots.chats.title', 'Chats')
  const members = useBotGroupMembers(group)
  const hasTools = useBotGroupRoomTools(group)
  return (
    <header
      data-bot-group-header=""
      className="@container/bot-chat-header relative flex h-10 shrink-0 items-center justify-center gap-1.5 px-24 [@container(height<15rem)]:h-8"
    >
      {members.length ? (
        <BotGroupFaces
          faces={botGroupFaces(members, botRefKey)}
          slot={24}
          className="size-pane-card-header"
        />
      ) : null}
      <h2 className="min-w-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              title={title}
              aria-label={`${title} · ${chatsLabel}`}
              className="flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[length:min(var(--text-sm),var(--chat-ui-size))] font-medium text-chat-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent @max-[20rem]/bot-chat-header:text-xs"
            >
              <span className="truncate">{title}</span>
              <ChevronDown className="size-3.5 shrink-0 text-chat-foreground-faint" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="center"
            className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-72"
          >
            <DropdownMenuLabel>{chatsLabel}</DropdownMenuLabel>
            <BotGroupThreadMenuItems group={group} offline={offline} />
            <DropdownMenuSeparator />
            <BotGroupNewThreadMenuItems group={group} />
          </DropdownMenuContent>
        </DropdownMenu>
      </h2>
      {hasTools ? (
        <BotGroupRoomTools
          group={group}
          threadId={threadId}
          searching={searching}
          onSearching={onSearching}
        />
      ) : null}
    </header>
  )
}
