import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import React from 'react'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotGroup, selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from '../../avatars/BotAvatar'
import { BotNeedsYouBadge } from '../../needs-you/BotNeedsYouBadge'
import { botRowLineAge, BotHoverLatestLine, BotRowLineView } from './BotRowActivityLine'
import { selectBotGroupRowLine, type BotRowLine } from './bot-row-activity-line'
import { useMinimalBotRows } from './BotMinimalRowParts'
import { useBotGroupNeedsYou, useBotGroupRowMarks } from './bot-row-marks'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'
import { botErrorMessage, botErrorText } from '../../core/bot-presentation'
import { botGroupFaces } from '../../../../../../shared/bots/groups/bot-group-face-layout'
import { BotGroupFaces } from '../../groups/BotGroupFaces'
import { isBotHomeOpenableHere } from '@/lib/workspace/ownership/route-bot-open'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'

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
  const { hostDown, windowMarkerKey, ...marks } = useBotGroupRowMarks(group, home)
  const offline = hostDown !== null
  const minimal = useMinimalBotRows()
  const now = useNow(60_000)
  const needsYou = useBotGroupNeedsYou(group, home, members, now)
  const line: BotRowLine = {
    kind: 'activity',
    place: null,
    ...selectBotGroupRowLine(group, members, t('bots.groups.you', 'You'))
  }
  return (
    <BotSidebarRow
      entryKey={botSidebarEntryKey(group)}
      avatar={
        minimal ? (
          // Two faces: a third or "+N" is unreadable this small.
          <BotGroupFaces
            faces={botGroupFaces(members.slice(0, 2), botRefKey)}
            className="size-4.5"
            slot={18}
          />
        ) : (
          <BotGroupFaces faces={botGroupFaces(members, botRefKey)} className="size-8" slot={32} />
        )
      }
      name={group.name}
      windowBadge={
        windowMarkerKey ? <WindowMarkerBadge windowKey={windowMarkerKey} variant="icon" /> : null
      }
      windowMarkerKey={windowMarkerKey}
      workspaceId={folderWorkspaceKey(home.id)}
      hostId={group.hostId}
      {...marks}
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
          <BotRowLineView line={line} unread={home.isUnread} now={now} down={hostDown} />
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
