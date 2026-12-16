import React, { useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { Trash2, Users } from 'lucide-react'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectDrawsNewWorktreeCards } from '@/store/appearance/worktree-card-style'
import type { AppState } from '@/store/types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotGroup } from '@/lib/bot-group-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getBotGroupThreadsKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './BotAvatar'
import { BotRowFoldSpacer, BotRowFoldToggle } from './BotRow'
import {
  BOT_WORKSPACE_LINE_INDENT,
  BOT_WORKSPACE_LINE_INDENT_NEW_CARD_STYLE
} from './BotSidebarEntry'
import { BotGroupThreads, reportBotGroupOpenError } from './BotGroupThreads'
import { botRowLineAge, BotHoverLatestLine, BotRowLineView } from './BotRowActivityLine'
import type { BotRowLine } from './bot-row-activity-line'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import { botGroupRowLine } from '../../../../shared/bots/bot-sidebar-entries'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { BotRowWindowMenuItems } from './BotRowContextMenu'
import { botErrorMessage } from './bot-presentation'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'

const createBotGroupStatusSelector = () =>
  createAgentStatusEpochSelector((state: AppState, group: Pick<BotGroup, 'members' | 'threads'>) =>
    botGroupStatus(group, state.agentStatusByPaneKey, Date.now())
  )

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
  const status = useAppStore((state) => selectGroupStatus(state, group))
  const hasThreads = (group.threads?.length ?? 0) > 0
  // A group shown in another window is a marker row: its threads live there.
  const showsThreads = hasThreads && !windowMarkerKey
  const foldKey = getBotGroupThreadsKey(group.id)
  const folded = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    collapsedGroups.has(foldKey)
  )
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const newCardStyle = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawsNewWorktreeCards
  )
  const line: BotRowLine = {
    kind: 'activity',
    place: null,
    ...botGroupRowLine(group, members, t('bots.groups.you', 'You'))
  }
  return (
    <>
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
        isActive={isActive && !windowMarkerKey}
        expanded={showsThreads ? !folded : undefined}
        dragHandle={dragHandle}
        beginRename={beginRename}
        onBeginRenameConsumed={onBeginRenameConsumed}
        onOpen={(event) => {
          if (event.detail > 1 || event.repeat) {
            return
          }
          if (windowMarkerKey) {
            void focusWindowByKey(windowMarkerKey).catch(() => {})
            return
          }
          void openBotGroup(group).then(onOpen).catch(reportBotGroupOpenError)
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
          windowMarkerKey ? null : <BotRowLineView line={line} unread={home.isUnread} now={now} />
        }
        trailing={
          windowMarkerKey ? null : hasThreads ? (
            <BotRowFoldToggle
              folded={folded}
              onToggle={() => toggleCollapsedGroup(foldKey)}
              label={
                folded
                  ? t('bots.groups.showThreads', 'Show threads in {{name}}', { name: group.name })
                  : t('bots.groups.hideThreads', 'Hide threads in {{name}}', { name: group.name })
              }
              working={status === 'working'}
            />
          ) : (
            <BotRowFoldSpacer working={status === 'working'} />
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
      {showsThreads && !folded ? (
        <div
          role="group"
          aria-label={group.name}
          data-bot-group-threads={group.id}
          className="mt-0.5 mb-1.5 flex flex-col gap-0.5 border-l border-border pl-2"
          style={{
            marginLeft: newCardStyle
              ? BOT_WORKSPACE_LINE_INDENT_NEW_CARD_STYLE
              : BOT_WORKSPACE_LINE_INDENT
          }}
        >
          <BotGroupThreads group={group} isGroupForeground={isActive} onOpen={onOpen} />
        </div>
      ) : null}
    </>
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
