import { Trash2, UserMinus, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { BotSidebarEntry } from '../sidebar/rows/BotSidebarEntry'
import { botRefKey } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { useBotGroupDelete } from './use-bot-group-delete'
import {
  botGroupMemberBotEntries,
  botGroupRosterWithoutMember,
  type BotGroupMemberBot
} from '#shared/bots/groups/bot-group-roster'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { botErrorText } from '../core/bot-presentation'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { openBotFromSidebar } from '../sidebar/rows/BotRow'

async function removeGroupMember(
  group: BotGroup,
  member: { bot: Bot; ref: { hostId: ExecutionHostId; id: string } },
  onGroupChanged: ((group: BotGroup) => void) | undefined
): Promise<BotGroup | null> {
  const roster = botGroupRosterWithoutMember(group, member.ref)
  if (roster.botIds.length === 0) {
    return null
  }
  const { remoteBots, ...localRoster } = roster
  const removesRemote =
    remoteBots !== undefined && remoteBots.length !== (group.remoteMembers?.length ?? 0)
  const saved = await callBotGroupRpc(group, 'bots.groups.update', {
    groupId: group.id,
    revision: group.revision,
    ...localRoster,
    ...(removesRemote ? { remoteBots } : {})
  })
  onGroupChanged?.(saved.group)
  await refreshBotHostGroups(group.hostId)
  return saved.group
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
  const [optimisticGroup, setOptimisticGroup] = useState<BotGroup | null>(null)
  const displayGroup =
    optimisticGroup && optimisticGroup.revision > group.revision ? optimisticGroup : group
  const members = useMemo(() => botGroupMemberBotEntries(displayGroup, bots), [displayGroup, bots])
  const deleteGroup = useBotGroupDelete()
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const remove = (member: (typeof members)[number]): void => {
    const key = botRefKey(member.ref)
    if (removing !== null) {
      return
    }
    setError(null)
    setRemoving(key)
    void removeGroupMember(displayGroup, member, onGroupChanged)
      .then((saved) => {
        if (saved) {
          setOptimisticGroup(saved)
        }
      })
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
          {members.map((member) => (
            <BotGroupManagementRow
              key={botRefKey(member.ref)}
              member={member}
              canRemove={
                (displayGroup.hostId === LOCAL_EXECUTION_HOST_ID ||
                  member.ref.hostId === displayGroup.hostId) &&
                !(member.ref.hostId === displayGroup.hostId && displayGroup.members.length === 1)
              }
              removing={removing === botRefKey(member.ref)}
              onRemove={() => void remove(member)}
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
  member,
  canRemove,
  removing,
  onRemove
}: {
  member: BotGroupMemberBot<Bot>
  canRemove: boolean
  removing: boolean
  onRemove: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { bot } = member
  const home = useAppStoreFields(['folderWorkspaces', 'repos', 'projectGroups'], (state) =>
    selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId)
  )
  if (!home) {
    return null
  }
  return (
    <BotSidebarEntry
      bot={bot}
      home={home}
      isActive={false}
      onOpen={() => openBotFromSidebar(bot, () => undefined)}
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
