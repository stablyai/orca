import { botRefKey } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupFaces } from '../../../../../shared/bots/groups/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { useBotGroupMembers } from './use-bot-group-members'

export function BotGroupChatHeader({
  group,
  title,
  children
}: {
  group: BotGroup
  title: string
  children?: React.ReactNode
}): React.JSX.Element {
  const members = useBotGroupMembers(group)
  return (
    <header
      data-bot-group-header=""
      className="@container/bot-chat-header relative flex h-10 shrink-0 items-center justify-center gap-1 px-2 [@container(height<15rem)]:h-8"
    >
      <div
        className={cn(
          'flex min-w-0 items-center gap-1.5',
          children && '@min-[20rem]/bot-chat-header:mx-14 @max-[20rem]/bot-chat-header:flex-1'
        )}
      >
        {members.length ? (
          <BotGroupFaces
            faces={botGroupFaces(members, botRefKey)}
            slot={24}
            className="size-pane-card-header @max-[11rem]/bot-chat-header:hidden"
          />
        ) : null}
        <h2
          className="truncate text-[length:min(var(--text-sm),var(--chat-ui-size))] font-medium text-chat-foreground @max-[20rem]/bot-chat-header:text-xs"
          title={title}
        >
          {title}
        </h2>
      </div>
      {children ? (
        <div className="flex shrink-0 items-center gap-1 @min-[20rem]/bot-chat-header:absolute @min-[20rem]/bot-chat-header:right-2">
          {children}
        </div>
      ) : null}
    </header>
  )
}
