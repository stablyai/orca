import { botRefKey } from '@/lib/bot-hosts'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupFaces } from '../../../../../shared/bots/groups/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { useBotGroupMembers } from './use-bot-group-members'

export function BotGroupChatHeader({
  group,
  title
}: {
  group: BotGroup
  title: string
}): React.JSX.Element {
  const members = useBotGroupMembers(group)
  return (
    <header
      data-bot-group-header=""
      className="@container/bot-chat-header relative flex h-10 shrink-0 items-center justify-center gap-1.5 px-2 [@container(height<15rem)]:h-8"
    >
      {group.avatar || members.length ? (
        <BotGroupFaces
          group={group}
          faces={botGroupFaces(members, botRefKey)}
          slot={24}
          className="size-pane-card-header"
        />
      ) : null}
      <h2
        className="truncate text-[length:min(var(--text-sm),var(--chat-ui-size))] font-medium text-chat-foreground @max-[20rem]/bot-chat-header:text-xs"
        title={title}
      >
        {title}
      </h2>
    </header>
  )
}
