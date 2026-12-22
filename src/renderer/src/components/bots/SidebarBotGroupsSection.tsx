import React, { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupMemberBots } from '../../../../shared/bots/bot-group-roster'
import { BOT_GROUPS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import * as pending from '../sidebar/worktree-list/navigation/pending-reveal-inputs'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotSidebarFilterHint } from './BotSidebarFilterHint'
import { BotSidebarSearchButton, BotSidebarSearchHost } from './BotSidebarSearch'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { useHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
import { LazyBotGroupMembersDialog } from './lazy-bot-dialogs'
import { useBotGroupDelete } from './use-bot-group-delete'
import { useBotSidebarList } from './use-bot-sidebar-list'
import { useBotSidebarRename } from './use-bot-sidebar-rename'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { useBotSidebarSelection } from './use-bot-sidebar-selection'

const EMPTY_BOTS: readonly Bot[] = []
const ACTIVE_BOT_GROUP_ROOM_FIELDS = [
  'activeView',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeGroupIdByWorktree',
  'groupsByWorktree',
  'unifiedTabsByWorktree'
] as const

export type SidebarBotGroupsSectionProps = {
  onOpenBot: () => void
  reorderable?: boolean
  standalone?: boolean
  sidebarOpen?: boolean
}

/** Top-level sidebar section dedicated to Bot Groups, independent from individual Bots. */
export function SidebarBotGroupsSection({
  onOpenBot,
  reorderable = false,
  standalone = false,
  sidebarOpen = true
}: SidebarBotGroupsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const groups = useBotGroups()
  const savedCollapsed = useAppStoreKey('collapsedGroups', (s) => s.has(BOT_GROUPS_GROUP_KEY))
  const activeRoomId = useAppStoreFields(ACTIVE_BOT_GROUP_ROOM_FIELDS, selectActiveBotGroupRoomId)
  const activeGroupId = activeRoomId ? findBotGroupRoom(groups, activeRoomId)?.group.id : null
  const folderWorkspaces = useBotHomeWorkspaces(EMPTY_BOTS, groups)
  const savedEntries = useHostKeyedBotSidebarEntries(EMPTY_BOTS, groups, folderWorkspaces)
  const deleteGroup = useBotGroupDelete()
  const [editingGroup, setEditingGroup] = useState<BotGroup | 'new' | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const hasEntries = savedEntries.length > 0
  const canCreateGroup = bots.length >= 2
  const search = useBotSidebarSearch({
    listRef,
    savedEntries,
    onOpenBot,
    enabled: hasEntries,
    foldGroupKey: BOT_GROUPS_GROUP_KEY,
    requireBots: false
  })
  const { open: searchOpen, endForReveal, focusRequest } = search
  const collapsed = !standalone && savedCollapsed && !searchOpen
  const list = useBotSidebarList(savedEntries, null, null, false, false)
  const { entries, arranged, rows } = list
  const canReorder = !search.showingResults && entries.length > 1
  const { selectionForEntry } = useBotSidebarSelection({
    entries,
    activeWorkspaceId: null,
    activeGroupId,
    scopeSelector: '[data-bot-groups-sidebar-list]'
  })
  const drag = useBotSidebarReorder(entries, listRef, canReorder, list.manual, list.showOrder)
  const draggingId = drag.state.draggingGroupId
  const listShown = !collapsed && rows.length > 0
  const busy = Boolean(search.showingResults || editingGroup)
  const cancelRename = !sidebarOpen || collapsed || busy || !!focusRequest
  const { reveal, revealId, handleRenameEntry, renameProps } = useBotSidebarRename(
    listRef,
    listShown,
    savedEntries,
    list.homeWorkers,
    arranged,
    entries,
    false,
    endForReveal,
    focusRequest?.entryId,
    cancelRename,
    { foldGroupKey: BOT_GROUPS_GROUP_KEY, revealKind: 'group' }
  )
  const toggleBotGroups = (): void => {
    if (!collapsed) {
      pending.cancelBotsReveal()
    }
    if (!search.endForFold()) {
      appStoreActions.toggleCollapsedGroup(BOT_GROUPS_GROUP_KEY)
    }
  }
  const collapseLabel = collapsed
    ? t('bots.groupsSection.expand', 'Expand Bot Groups')
    : t('bots.groupsSection.collapse', 'Collapse Bot Groups')
  const newGroupLabel = t('bots.groups.newGroup', 'New group')
  const needsTwoBotsLabel = t('bots.groups.needsTwoBots', 'A group needs at least two bots.')
  const searchLabel = t('bots.groupsSection.search', 'Search bot groups')
  const unreadCount = savedEntries.filter((entry) => entry.home.isUnread).length

  return (
    <div
      data-bot-groups-section=""
      className={cn(
        'flex min-h-0 flex-col',
        '[[role=status]+&]:contents [&>[data-sidebar-section-header]]:order-first',
        searchOpen && 'grow'
      )}
    >
      <SidebarSectionHeader
        customizeSection="bot-groups"
        title={t('bots.groupsSection.title', 'Bot Groups')}
        sectionId="bot-groups"
        reorderable={reorderable}
        fold={
          standalone
            ? undefined
            : {
                collapsed,
                label: t(
                  'bots.groupsSection.summary',
                  '{{action}}, {{total}} groups, {{unread}} unread',
                  {
                    action: collapseLabel,
                    total: savedEntries.length,
                    unread: unreadCount
                  }
                ),
                tooltip: collapseLabel,
                onToggle: toggleBotGroups
              }
        }
        summary={
          collapsed && savedEntries.length > 0 ? (
            <span
              data-bot-groups-collapsed-summary=""
              className="pointer-events-none ml-auto flex shrink-0 items-center gap-1.5 pr-1 text-2xs tabular-nums text-muted-foreground"
            >
              {unreadCount > 0 ? (
                <span className="size-1.5 rounded-full bg-unread" aria-hidden="true" />
              ) : null}
              <span>{savedEntries.length}</span>
            </span>
          ) : null
        }
        actions={
          collapsed ? null : (
            <>
              {hasEntries ? (
                <BotSidebarSearchButton
                  open={searchOpen}
                  buttonRef={search.buttonRef}
                  onToggle={search.toggleOpen}
                  label={searchLabel}
                />
              ) : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="shrink-0"
                      data-bot-groups-new-button=""
                      disabled={!canCreateGroup}
                      aria-label={
                        canCreateGroup ? newGroupLabel : `${newGroupLabel}. ${needsTwoBotsLabel}`
                      }
                      onClick={() => setEditingGroup('new')}
                    >
                      <Plus className="size-3" />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {canCreateGroup ? newGroupLabel : needsTwoBotsLabel}
                </TooltipContent>
              </Tooltip>
            </>
          )
        }
      />
      <BotSidebarSearchHost
        search={search}
        isDragArmed={drag.isDragArmed}
        searchLabel={searchLabel}
        searchSection="bot-groups"
        panel={{
          entries: arranged,
          allEntries: savedEntries,
          bots,
          onRenameEntry: handleRenameEntry,
          onManageGroupMembers: setEditingGroup
        }}
      >
        <BotsRevealProvider value={reveal}>
          <div
            ref={listRef}
            data-bot-sidebar-list=""
            data-bot-groups-sidebar-list=""
            className={cn(
              'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
              rows.length > 0 && 'pb-1 px-1',
              collapsed && 'hidden'
            )}
          >
            {collapsed ? null : (
              <>
                {hasEntries && !arranged.length ? (
                  <BotSidebarFilterHint focusRef={search.buttonRef} />
                ) : null}
                {!hasEntries ? (
                  <div
                    data-bot-groups-empty=""
                    className="flex items-center px-3 py-1.5 text-xs text-muted-foreground"
                  >
                    <span className="min-w-0 truncate">
                      {t('bots.groupsSection.empty', 'No bot groups yet')}
                    </span>
                  </div>
                ) : null}
                {rows.length > 0 ? (
                  <BotSidebarVirtualRows
                    entries={rows}
                    draggingId={draggingId}
                    revealId={revealId}
                    renderEntry={(entry, index, _fallback, previewRef) => {
                      if (entry.kind !== 'group') {
                        return null
                      }
                      const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
                      const entryDrag: BotSidebarEntryDrag | undefined = canReorder
                        ? {
                            index,
                            dragging: draggingId === entry.id,
                            settling: draggingId !== null,
                            offset: drag.offsets?.get(entry.id) ?? 0,
                            onPointerDown: (event: React.PointerEvent<HTMLElement>) =>
                              drag.onHandlePointerDown(event, entry.id)
                          }
                        : undefined
                      const rename = renameProps(entry.id)
                      return (
                        <BotSidebarDragFrame id={entry.id} drag={entryDrag} rowRef={rowRef}>
                          <BotGroupRow
                            group={entry.group}
                            home={entry.home}
                            members={botGroupMemberBots(entry.group, bots)}
                            isActive={activeGroupId === entry.group.id}
                            onOpen={onOpenBot}
                            onManageMembers={() => setEditingGroup(entry.group)}
                            onDelete={() => void deleteGroup(entry.group)}
                            dragHandle={canReorder}
                            {...rename}
                            selection={selectionForEntry(entry)}
                          />
                        </BotSidebarDragFrame>
                      )
                    }}
                  />
                ) : null}
                {draggingId !== null && drag.dropIndicatorY !== null ? (
                  <WorktreeSidebarDropIndicator y={drag.dropIndicatorY} />
                ) : null}
              </>
            )}
          </div>
        </BotsRevealProvider>
      </BotSidebarSearchHost>
      {editingGroup ? (
        <LazyBotGroupMembersDialog
          group={editingGroup === 'new' ? undefined : editingGroup}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
    </div>
  )
}
