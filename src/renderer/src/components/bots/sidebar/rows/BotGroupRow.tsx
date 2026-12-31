import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import React, { useMemo, useState } from 'react'
import { useBotHostDown } from '@/lib/bot-host-views'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotGroup, selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { selectBotGroupFoldedRowLine } from '#shared/bots/sidebar/bot-group-workers'
import type { BotWorkspaceLiveCounts } from '#shared/bots/sidebar/bot-sidebar-workspaces'
import { useGroupItemCount } from './use-group-item-count'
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
const NO_LIVE_WORKSPACES: BotWorkspaceLiveCounts = { permission: 0, working: 0 }

type BotGroupRowFold = {
  folded: boolean
  total: number
  counts: BotWorkspaceLiveCounts
  onToggle: () => void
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
  fold = null,
  windowMarkerCounts = NO_LIVE_WORKSPACES,
  workerPermissionCount,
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
  /** The fold toggle for a group with worker rows under it. */
  fold?: BotGroupRowFold | null
  /** Live worker counts when this group is a popped-out window marker row. */
  windowMarkerCounts?: BotWorkspaceLiveCounts
  /** Live workers nested under this group that wait on owner permission. */
  workerPermissionCount?: number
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
  const groupItemCount = useGroupItemCount(group, members, now)
  const workerCounts = windowMarkerKey ? windowMarkerCounts : (fold?.counts ?? NO_LIVE_WORKSPACES)
  const permissionCount = workerPermissionCount ?? workerCounts.permission
  const needsYou = offline || windowMarkerKey ? 0 : asks + groupItemCount + permissionCount
  const activityLine: BotRowLine = {
    kind: 'activity',
    place: null,
    ...selectBotGroupRowLine(group, members, t('bots.groups.you', 'You'))
  }
  const { line, foldedStatus } = selectBotGroupFoldedRowLine({
    folded: fold?.folded === true,
    offline,
    isWindowMarker: Boolean(windowMarkerKey),
    counts: workerCounts,
    needsYouCount: needsYou,
    activityLine
  })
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
      onOpen={(event) => {
        if (event.detail > 1 || event.repeat) {
          return
        }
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
      foldedStatus={foldedStatus}
      fold={fold ? { open: !fold.folded, name: group.name, onToggle: fold.onToggle } : null}
      hoverDetails={() => (
        <BotGroupHoverDetails
          group={group}
          members={members}
          latest={<BotHoverLatestLine line={activityLine} now={now} />}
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
