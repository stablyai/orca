import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import React, { useMemo, useState } from 'react'
import { useBotHostDown } from '@/lib/bot-host-views'
import {
  readBotHostState,
  readBotItemsNeedingOwner,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotGroup, selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import type { Bot } from '../../../../../../shared/bot-types'
import { botGroupSessionIds, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupItemInGroup } from '#shared/bots/groups/bot-group-items-scope'
import { isBotItemSnoozed } from '#shared/bots/items/bot-items'
import { useBotNeedsYouLists } from '@/components/bots/hosts/use-bot-needs-you-items'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from '../../avatars/BotAvatar'
import { useFolderAttention, type BotAskPanes } from '../../folders/bot-folder-attention'
import { BotNeedsYouBadge } from '../../needs-you/BotNeedsYouBadge'
import { botRowLineAge, BotHoverLatestLine, BotRowLineView } from './BotRowActivityLine'
import { selectBotGroupRowLine, type BotRowLine } from './bot-row-activity-line'
import { botGroupStatus } from '../../../../../../shared/bots/groups/bot-group-status'
import { useMovedGroupStatus } from '../../home-chat/bot-feed-home-status'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'
import { botErrorMessage, botErrorText } from '../../core/bot-presentation'
import { botGroupFaces } from '../../../../../../shared/bots/groups/bot-group-face-layout'
import { BotGroupFaces } from '../../groups/BotGroupFaces'
import { isBotHomeOpenableHere } from '@/lib/workspace/ownership/route-bot-open'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'

const createBotGroupStatusSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusByPaneKey' | 'agentStatusEpoch'>,
      group: Pick<BotGroup, 'members' | 'threads'>
    ) => botGroupStatus(group, state.agentStatusByPaneKey, Date.now())
  )

const NO_ASKS: BotAskPanes = new Map()

// Keep items out of folder totals: the member bot already counts them there.
function useGroupItemCount(group: BotGroup, members: readonly Bot[], now: number): number {
  const readOwners = useShallow((bots: readonly Bot[]) =>
    readBotHostState(group.hostId) === 'live'
      ? bots.filter(
          (bot) =>
            bot.hostId === group.hostId && !bot.paused && (readBotItemsNeedingOwner(bot) ?? 0) > 0
        )
      : []
  )
  const owners = useAppViewExternalStore(subscribeToBotChanges, () => readOwners(members))
  const lists = useBotNeedsYouLists(owners)
  return useMemo(() => {
    if (!lists.length) {
      return 0
    }
    const sessions = new Set(botGroupSessionIds([group, ...(group.threads ?? [])]))
    let count = 0
    for (const list of lists) {
      for (const item of list?.items ?? []) {
        if (!isBotItemSnoozed(item, now) && botGroupItemInGroup(item, sessions)) {
          count++
        }
      }
    }
    return count
  }, [group, lists, now])
}

/** A group in the Bots section: its members' faces, then the room's newest post. */
export function BotGroupRow({
  group,
  home,
  members,
  isActive,
  onOpen,
  onManageMembers,
  onDelete,
  dragHandle = false,
  beginRename = false,
  onBeginRenameConsumed,
  selection
}: {
  group: BotGroup
  home: FolderWorkspace
  /** Its members' bots, as loaded. */
  members: readonly Bot[]
  isActive: boolean
  onOpen: () => void
  onManageMembers: () => void
  onDelete: () => void
  dragHandle?: boolean
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  selection?: BotSidebarRowSelection
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const down = useBotHostDown(group.hostId)
  const offline = down !== null
  const workspaceId = folderWorkspaceKey(home.id)
  const ownershipIndex = useWindowOwnershipIndex()
  const windowMarkerKey = getSidebarWorkspaceMarkerWindowKey(
    workspaceId,
    group.hostId,
    ownershipIndex
  )
  const now = useNow(60_000)
  // Recompute only when agentStatusEpoch or group changes (turn/state updates and freshness ticks).
  const [selectGroupStatus] = useState(createBotGroupStatusSelector)
  const storeStatus = useAppStoreFieldsWhen(
    !offline && !windowMarkerKey,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    (state) => selectGroupStatus(state, group),
    null
  )
  const movedStatus = useMovedGroupStatus(group, !offline && Boolean(windowMarkerKey))
  const status = windowMarkerKey ? movedStatus : storeStatus
  const entry = useMemo(
    () => [{ id: botSidebarEntryKey(group), kind: 'group' as const, group, home }],
    [group, home]
  )
  const { count: asks } = useFolderAttention(entry, NO_ASKS)
  const needsYou = asks + useGroupItemCount(group, members, now)
  const line: BotRowLine = {
    kind: 'activity',
    place: null,
    ...selectBotGroupRowLine(group, members, t('bots.groups.you', 'You'))
  }
  return (
    <BotSidebarRow
      entryKey={botSidebarEntryKey(group)}
      avatar={
        <BotGroupFaces faces={botGroupFaces(members, botRefKey)} className="size-8" slot={32} />
      }
      name={group.name}
      windowBadge={
        windowMarkerKey ? <WindowMarkerBadge windowKey={windowMarkerKey} variant="icon" /> : null
      }
      windowMarkerKey={windowMarkerKey}
      workspaceId={workspaceId}
      hostId={group.hostId}
      status={status}
      isUnread={home.isUnread}
      isActive={isActive && !windowMarkerKey}
      dragHandle={dragHandle}
      beginRename={beginRename}
      onBeginRenameConsumed={onBeginRenameConsumed}
      onOpen={() => {
        const opensHere = isBotHomeOpenableHere(group)
        void openBotGroup(group)
          .then((roomId) => {
            // Another window shows the room then, so this one stays as it is.
            const front = selectActiveBotGroupRoomId(useAppStore.getState())
            if (roomId !== null && opensHere && front === roomId) {
              onOpen()
            }
          })
          .catch((error: unknown) => toast.error(botErrorText(error)))
      }}
      onRename={async (name) => {
        try {
          await callBotRpc(group, 'bots.groups.update', {
            groupId: group.id,
            revision: group.revision,
            name
          })
        } catch (error) {
          throw new Error(botErrorMessage(error))
        }
      }}
      age={offline || windowMarkerKey || needsYou ? null : botRowLineAge(line, now, intlLocale)}
      needsYou={needsYou ? <BotNeedsYouBadge count={needsYou} /> : null}
      line={
        windowMarkerKey ? null : (
          <BotRowLineView line={line} unread={home.isUnread} now={now} down={down} />
        )
      }
      hoverDetails={() => (
        <BotGroupHoverDetails
          group={group}
          members={members}
          latest={<BotHoverLatestLine line={line} now={now} />}
        />
      )}
      menuHeader={
        <BotRowWindowMenuItems
          bot={group}
          home={home}
          windowKey={windowMarkerKey}
          offline={offline}
        />
      }
      menuItems={
        <ContextMenuItem onSelect={onManageMembers}>
          <Users className="size-3.5" />
          {t('bots.groups.manageMembersMenu', 'Manage members…')}
        </ContextMenuItem>
      }
      menuFooter={
        <>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 className="size-3.5" />
            {t('bots.groups.deleteGroupMenu', 'Delete group…')}
          </ContextMenuItem>
        </>
      }
      selection={selection}
    />
  )
}

function BotGroupHoverDetails({
  group,
  members,
  latest
}: {
  group: BotGroup
  members: readonly Bot[]
  /** The row's second line, whole. */
  latest: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <div className="break-words text-[13px] font-semibold leading-snug text-foreground">
        {group.name}
      </div>
      <div className="flex flex-col gap-1.5">
        {members.map((bot) => (
          <div key={botRefKey(bot)} className="flex items-center gap-2 text-xs text-foreground">
            <BotAvatar bot={bot} className="size-5 rounded text-2xs" />
            <span className="min-w-0 truncate">{bot.name}</span>
          </div>
        ))}
      </div>
      {latest}
    </div>
  )
}
