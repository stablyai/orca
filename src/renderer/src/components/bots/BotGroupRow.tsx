import React, { useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotGroup } from '@/lib/bot-group-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './BotAvatar'
import { botRowLineAge, BotHoverLatestLine, BotRowLineView } from './BotRowActivityLine'
import type { BotRowLine } from './bot-row-activity-line'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import { botGroupRowLine } from '../../../../shared/bots/bot-sidebar-entries'
import {
  botGroupFoldMark,
  type BotGroupMemberSignals
} from '../../../../shared/bots/bot-sidebar-group-rows'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { BotRowWindowMenuItems } from './BotRowContextMenu'
import { botErrorMessage, botErrorText } from './bot-presentation'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { BotGroupFoldToggle } from './BotGroupFoldToggle'
import { BotRowHostIcon } from './BotRow'
import { useBotHostLabel } from './use-bot-host-label'

const createBotGroupStatusSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusByPaneKey' | 'agentStatusEpoch'>,
      group: Pick<BotGroup, 'members' | 'threads'>
    ) => botGroupStatus(group, state.agentStatusByPaneKey, Date.now())
  )

/** Set for a group with members listed: its fold strip, which unfolds them under its row. */
export type BotGroupRowFold = {
  open: boolean
  /** What its listed members are up to, for the folded strip and the name. */
  signals: BotGroupMemberSignals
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
  dragHandle = false,
  dropTarget = false,
  fold = null,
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
  /** A dragged bot is over the row and would join the group on drop. */
  dropTarget?: boolean
  fold?: BotGroupRowFold | null
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  selection?: BotSidebarRowSelection
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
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
  const status = useAppStoreFields(['agentStatusByPaneKey', 'agentStatusEpoch'], (state) =>
    selectGroupStatus(state, group)
  )
  const hostLabel = useBotHostLabel(group.hostId)
  const line: BotRowLine = {
    kind: 'activity',
    place: null,
    ...botGroupRowLine(group, members, t('bots.groups.you', 'You'))
  }
  return (
    <BotSidebarRow
      avatar={
        <BotGroupFaces
          faces={botGroupFaces(members, (bot) => bot.id)}
          className="size-8"
          slot={32}
        />
      }
      name={group.name}
      windowBadge={
        windowMarkerKey ? <WindowMarkerBadge windowKey={windowMarkerKey} variant="icon" /> : null
      }
      windowMarkerKey={windowMarkerKey}
      workspaceId={workspaceId}
      hostId={LOCAL_EXECUTION_HOST_ID}
      status={status}
      isUnread={home.isUnread}
      // A member's unread bolds the group's name, open or folded.
      titleUnread={home.isUnread || (fold?.signals.unread ?? false)}
      isActive={isActive && !windowMarkerKey}
      expanded={fold ? fold.open : undefined}
      dragHandle={dragHandle}
      dropTarget={dropTarget}
      beginRename={beginRename}
      onBeginRenameConsumed={onBeginRenameConsumed}
      onOpen={() => {
        if (windowMarkerKey) {
          void focusWindowByKey(windowMarkerKey).catch(() => {})
          return
        }
        void openBotGroup(group)
          .then(onOpen)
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
      age={windowMarkerKey ? null : botRowLineAge(line, now, intlLocale)}
      line={
        windowMarkerKey ? null : (
          <BotRowLineView
            line={line}
            unread={home.isUnread}
            now={now}
            leading={hostLabel ? <BotRowHostIcon label={hostLabel} /> : null}
          />
        )
      }
      trailing={
        fold ? (
          <BotGroupFoldToggle
            groupName={group.name}
            open={fold.open}
            mark={botGroupFoldMark({
              open: fold.open,
              roomWorking: status === 'working',
              members: fold.signals
            })}
            onToggle={fold.onToggle}
          />
        ) : null
      }
      hoverDetails={() => (
        <BotGroupHoverDetails
          group={group}
          members={members}
          latest={<BotHoverLatestLine line={line} now={now} />}
        />
      )}
      menuHeader={
        windowMarkerKey ? (
          <BotRowWindowMenuItems
            bot={group}
            home={home}
            windowKey={windowMarkerKey}
            offline={false}
            allowPopOut={false}
          />
        ) : null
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
          <div key={bot.id} className="flex items-center gap-2 text-xs text-foreground">
            <BotAvatar bot={bot} className="size-5 rounded text-2xs" />
            <span className="min-w-0 truncate">{bot.name}</span>
          </div>
        ))}
      </div>
      {latest}
    </div>
  )
}
