import React, { useCallback, useEffect, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  botGroupWorkersFoldKey,
  countGroupWorkerStatuses,
  type BotGroupPartitionedWorkers
} from '#shared/bots/sidebar/bot-group-workers'
import { botListsUnderRow } from '#shared/bots/sidebar/bot-sidebar-tree'
import { capBotWorkspaceLines } from '#shared/bots/sidebar/bot-sidebar-workspaces'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import {
  useBotEntryShortcutWorkersLifecycle,
  useBotExpandedShortcutWorkersReport,
  type BotWindowEntryWorkersHandler
} from '../../hosts/bot-window-scope'
import { useLiveWorkspaceStatuses } from '../../work/use-bot-worker-statuses'
import { observeBotActiveLine } from '../bot-auto-unfold-memory'
import { setBotSidebarChildren } from '../bot-sidebar-child-presence'
import { useBotSidebarPaging } from '../bot-sidebar-paging'
import { useBotsRevealSettle } from '../bots-sidebar-reveal-context'
import { BotSidebarDragFrame } from '../ordering/BotSidebarDragFrame'
import { BotGroupRow } from './BotGroupRow'
import { BOT_WORKSPACE_LINE_INDENT } from './BotSidebarEntry'
import type { BotSidebarRowSelection } from './BotSidebarRow'
import { useOrderedVisibleBotWorkspaces } from './use-bot-sidebar-entry-workspaces'

const EMPTY_GROUP_WORKERS: BotGroupPartitionedWorkers<Bot> = {
  childWorktrees: [],
  lineageChildrenByParentIdentity: new Map(),
  ownerBotByIdentity: new Map()
}

/** A Bot group row with worker workspaces started from that group's chats nested beneath it. */
export const BotGroupSidebarEntry = React.memo(function BotGroupSidebarEntry({
  group,
  home,
  members,
  groupWorkers = EMPTY_GROUP_WORKERS,
  isActive,
  onOpen,
  onManageMembers,
  onDelete,
  dragIndex,
  rowRef,
  beginRename = false,
  onBeginRenameConsumed,
  alwaysExpanded = false,
  ignoreSleepingWorkers = false,
  onShortcutWorkersChange,
  selection
}: {
  group: BotGroup
  home: FolderWorkspace
  members: readonly Bot[]
  groupWorkers?: BotGroupPartitionedWorkers<Bot>
  isActive: boolean
  onOpen: () => void
  onManageMembers: () => void
  onDelete: () => void
  dragIndex?: number
  rowRef?: React.Ref<HTMLDivElement>
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  alwaysExpanded?: boolean
  ignoreSleepingWorkers?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  selection?: BotSidebarRowSelection
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(group.hostId)
  const homeKey = folderWorkspaceKey(home.id)
  const ownershipIndex = useWindowOwnershipIndex()
  const windowMarkerKey = getSidebarWorkspaceMarkerWindowKey(homeKey, group.hostId, ownershipIndex)
  const foldKey = botGroupWorkersFoldKey(group)
  const foldedInStore = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    collapsedGroups.has(foldKey)
  )
  const folded = alwaysExpanded ? false : foldedInStore
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const { workspaces, lineageChildrenByParentIdentity, activeLine } =
    useOrderedVisibleBotWorkspaces(
      groupWorkers.childWorktrees,
      groupWorkers.lineageChildrenByParentIdentity,
      home.executionHostId,
      ignoreSleepingWorkers
    )
  const workspaceIds = useMemo(() => workspaces.map((worktree) => worktree.id), [workspaces])
  const entryKey = botSidebarEntryKey(group)
  const hasWorkers = workspaces.length > 0
  const listsUnderRow =
    !windowMarkerKey && hasWorkers && botListsUnderRow({ folded, hostDown: offline })
  useBotEntryShortcutWorkersLifecycle(onShortcutWorkersChange, entryKey, listsUnderRow)
  useEffect(() => {
    setBotSidebarChildren(entryKey, {
      workspaces: hasWorkers,
      available: !offline && !windowMarkerKey
    })
  }, [entryKey, hasWorkers, offline, windowMarkerKey])
  const statuses = useLiveWorkspaceStatuses(workspaceIds)
  const liveCounts = countGroupWorkerStatuses(statuses.values())
  const activeLineId = activeLine?.id ?? null
  const listedOnlyHere = useAppStoreKey(
    'hideBotCreatedWorkspaces',
    (hideBotCreatedWorkspaces) => hideBotCreatedWorkspaces !== false
  )
  useEffect(() => {
    if (windowMarkerKey || !hasWorkers) {
      return
    }
    const changed = observeBotActiveLine(foldKey, activeLineId, listedOnlyHere)
    if (
      changed &&
      listedOnlyHere &&
      activeLineId &&
      useAppStore.getState().collapsedGroups.has(foldKey)
    ) {
      toggleCollapsedGroup(foldKey)
    }
  }, [activeLineId, foldKey, hasWorkers, listedOnlyHere, toggleCollapsedGroup, windowMarkerKey])
  useBotsRevealSettle(entryKey, true)

  const { showAllWorkspaces, toggleWorkspaces } = useBotSidebarPaging(entryKey)
  const capped = listsUnderRow ? capBotWorkspaceLines(workspaces, activeLine) : null
  const shown = capped ? (showAllWorkspaces ? workspaces : capped.visible) : null
  useBotExpandedShortcutWorkersReport(
    onShortcutWorkersChange,
    entryKey,
    listsUnderRow,
    shown,
    lineageChildrenByParentIdentity
  )
  const lineBotOf = useCallback(
    (worktree: Worktree) =>
      groupWorkers.ownerBotByIdentity.get(getWorktreeHostIdentity(worktree)) ?? undefined,
    [groupWorkers.ownerBotByIdentity]
  )

  return (
    <BotSidebarDragFrame id={entryKey} dragIndex={dragIndex} offline={offline} rowRef={rowRef}>
      <BotGroupRow
        group={group}
        home={home}
        members={members}
        isActive={isActive}
        onOpen={onOpen}
        onManageMembers={onManageMembers}
        onDelete={onDelete}
        windowMarkerCounts={liveCounts}
        workerPermissionCount={liveCounts.permission}
        dragHandle={dragIndex !== undefined && !offline}
        beginRename={beginRename}
        onBeginRenameConsumed={onBeginRenameConsumed}
        selection={selection}
        fold={
          alwaysExpanded || offline || windowMarkerKey || !hasWorkers
            ? null
            : {
                folded,
                total: workspaces.length,
                counts: liveCounts,
                onToggle: () => toggleCollapsedGroup(foldKey)
              }
        }
      />
      {!listsUnderRow || !capped || !shown ? null : (
        <div
          className="flex flex-col gap-1 pt-1 pb-2 empty:hidden"
          style={{ marginLeft: BOT_WORKSPACE_LINE_INDENT }}
        >
          <div className="-ml-1 flex flex-col gap-1">
            <AttachedWorktreeCards
              roots={shown}
              lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
              compactLine
              lineOwnerHostId={group.hostId}
              lineBotOf={lineBotOf}
              onOpen={onOpen}
            />
          </div>
          {capped.hiddenCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ml-1 self-start"
              onClick={toggleWorkspaces}
            >
              <span className="text-muted-foreground">
                {showAllWorkspaces
                  ? t('bots.workspaces.showFewer', 'Show fewer')
                  : t('bots.workspaces.showMore', 'Show {{count}} more', {
                      count: capped.hiddenCount
                    })}
              </span>
            </Button>
          ) : null}
        </div>
      )}
    </BotSidebarDragFrame>
  )
})
