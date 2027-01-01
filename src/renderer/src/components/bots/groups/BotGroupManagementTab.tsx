import { Trash2, UserMinus, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { BotRow } from '../sidebar/rows/BotRow'
import { BotRowChatInfoPopover } from '../sidebar/rows/BotRowChatInfoPopover'
import { botRefKey } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { useBotGroupDelete } from './use-bot-group-delete'
import {
  botGroupMemberBots,
  botGroupRosterWithoutMember
} from '#shared/bots/groups/bot-group-roster'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botErrorText } from '../core/bot-presentation'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'

async function removeGroupMember(
  group: BotGroup,
  bot: Bot,
  onGroupChanged: ((group: BotGroup) => void) | undefined
): Promise<void> {
  const roster = botGroupRosterWithoutMember(group, bot)
  if (roster.botIds.length === 0) {
    return
  }
  const saved = await callBotGroupRpc(group, 'bots.groups.update', {
    groupId: group.id,
    revision: group.revision,
    ...roster
  })
  onGroupChanged?.(saved.group)
  await refreshBotHostGroups(group.hostId)
}

/** A group's Home companion tab, with each current member's status and controls. */
export function BotGroupManagementTab({
  group,
  onGroupChanged
}: {
  group: BotGroup
  onGroupChanged?: (group: BotGroup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const members = useMemo(() => botGroupMemberBots(group, bots), [group, bots])
  const deleteGroup = useBotGroupDelete()
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const remove = (bot: Bot): void => {
    const key = botRefKey(bot)
    if (removing !== null) {
      return
    }
    setError(null)
    setRemoving(key)
    void removeGroupMember(group, bot, onGroupChanged)
      .catch((caught: unknown) => setError(botErrorText(caught)))
      .finally(() => setRemoving(null))
  }

  return (
    <section
      aria-label={t('bots.groups.managementTab', 'Management')}
      className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
    >
      <div>
        <h2 className="text-sm font-semibold text-foreground">
          {t('bots.groups.managementTab', 'Management')}
        </h2>
      </div>
      {members.length > 0 ? (
        <div role="list" className="flex flex-col gap-2">
          {members.map((bot) => (
            <BotGroupManagementRow
              key={botRefKey(bot)}
              bot={bot}
              group={group}
              canRemove={!(bot.hostId === group.hostId && group.members.length === 1)}
              removing={removing === botRefKey(bot)}
              onRemove={() => void remove(bot)}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
          <Users className="size-5" />
          {t('bots.groups.panel.noMembers', 'No bots in this group')}
        </div>
      )}
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-auto border-t border-border pt-4">
        <Button variant="ghost-destructive" size="sm" onClick={() => void deleteGroup(group)}>
          <Trash2 className="size-3.5" />
          {t('bots.groups.deleteGroup', 'Delete group')}
        </Button>
      </div>
    </section>
  )
}

function BotGroupManagementRow({
  bot,
  group,
  canRemove,
  removing,
  onRemove
}: {
  bot: Bot
  group: BotGroup
  canRemove: boolean
  removing: boolean
  onRemove: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const home = useAppStore((state) =>
    selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId) ??
      selectFolderWorkspaceOnHost(state, group.folderWorkspaceId, group.hostId)
  )
  if (!home) {
    return null
  }
  return (
    <BotRow
      bot={bot}
      home={home}
      isActive={false}
      onOpen={() => undefined}
      chatInfo={<BotRowChatInfoPopover bot={bot} />}
      menuFooterExtra={
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            disabled={!canRemove || removing}
            onSelect={onRemove}
          >
            <UserMinus className="size-3.5" />
            {t('bots.groups.removeFromGroup', 'Remove from group')}
          </ContextMenuItem>
        </>
      }
    />
  )
}

export default BotGroupManagementTab
