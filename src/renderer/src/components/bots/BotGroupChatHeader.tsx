import { BotGroupWorkspacePicker, type GroupWorkspaceSource } from './BotGroupWorkspacePicker'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { useBotGroupMembers } from './use-bot-group-members'

export function BotGroupChatHeader({
  group,
  threadId,
  title,
  workspaceSource
}: {
  group: BotGroup
  threadId?: string
  title: string
  workspaceSource?: GroupWorkspaceSource
}): React.JSX.Element {
  const members = useBotGroupMembers(group)
  if (workspaceSource) {
    return (
      <header
        data-bot-group-header=""
        className="flex min-w-0 shrink-0 flex-col items-center px-2 py-1"
      >
        <div className="flex max-w-full items-center gap-1.5">
          {members.length > 0 && (
            <BotGroupFaces
              faces={botGroupFaces(members, botRefKey)}
              slot={24}
              className="size-pane-card-header"
            />
          )}
          <h2 className="truncate text-sm font-medium text-chat-foreground" title={title}>
            {title}
          </h2>
        </div>
        <BotGroupWorkspacePicker
          key={JSON.stringify([group.hostId, group.id])}
          group={group}
          threadId={threadId}
          source={workspaceSource}
        />
      </header>
    )
  }
  return (
    <header
      data-bot-group-header=""
      className="@container/bot-chat-header relative flex h-10 shrink-0 items-center justify-center gap-1.5 px-2 [@container(height<15rem)]:h-8"
    >
      {members.length ? (
        <BotGroupFaces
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
