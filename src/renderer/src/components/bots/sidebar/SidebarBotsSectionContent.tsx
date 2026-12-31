import { FolderMinus } from 'lucide-react'
import { botRefKey } from '@/lib/bot-hosts'
import { BotSidebarFilterHint } from './BotSidebarFilterHint'
import { useBotSidebarRename } from './use-bot-sidebar-rename'
import { BotFolderRow, BotPinnedHeader } from '../folders/BotFolderRow'
import { HiddenBotsNotice } from './HiddenBotsMenu'
import { BotFolderProvider } from '../folders/BotFolderProvider'
import { useSidebarBotCreation } from './use-sidebar-bot-creation'
import { useBotSidebarList } from './use-bot-sidebar-list'
import { useReviewFolder } from '../sharing/use-review-folder'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '#shared/bot-types'
import React, { useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import * as group from '../../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { botGroupMemberBots } from '../../../../../shared/bots/groups/bot-group-roster'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { BotSidebarDragFrame, BotSidebarDragContext } from './ordering/BotSidebarDragFrame'
import { BotGroupRow } from './rows/BotGroupRow'
import { SharedBotRequestRows } from '../sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from '../groups/use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'

import { LazyBotGroupMembersDialog, LazyBotCreationDialog } from '../create/lazy-bot-dialogs'
import { summarizeBotPreview } from '../../../../../shared/bots/sidebar/bot-collapsed-preview'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import * as pending from '../../sidebar/worktree-list/navigation/pending-reveal-inputs'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { BotSidebarVirtualRows } from './rows/BotSidebarVirtualRows'
import { useBotSidebarReorder } from './ordering/use-bot-sidebar-reorder'
import { useBotSidebarSelection } from './ordering/use-bot-sidebar-selection'
import { BotWindowOfflineStrip, BotWindowUnresolvedBotRow } from './rows/BotWindowOfflineRows'
import {
  collectUnresolvedBotWindowClaims,
  useBotWindowScopedLists,
  useBotWindowShortcutTargetsSync
} from '../hosts/bot-window-scope'
import { appStoreActions } from '@/store/actions'
import * as cycle from './ordering/bots-keyboard-cycle-publication'

const BotEntry = lazyWithPreload(
  () => import('./rows/BotSidebarEntry').then((module) => ({ default: module.BotSidebarEntry })),
  { reloadKey: 'bot-sidebar-entry' }
)

const BotEntryWithFallback = React.memo(BotEntry.WithFallback)

const cycleOriginFields = ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'] as const

/** Lists bots from this computer and paired servers in the sidebar. */
export function SidebarBotsSectionContent({
  Entry: EagerEntry,
  startWithFolder = false,
  sidebarOpen = true,
  onOpenBot,
  reorderable = false,
  standalone = false,
  windowScoped = false,
  mixedSidebar = false,
  flushTop,
  tabScoped = false,
  scopedClaims
}: SidebarBotsSectionProps & {
  startWithFolder?: boolean
  sidebarOpen?: boolean
  Entry?: React.ComponentType<React.ComponentProps<typeof BotEntry>>
}): React.JSX.Element {
  const t = useTranslate()
  const hasRequests = useSharedBotRequests(!windowScoped).length > 0 && !windowScoped
  const savedCollapsed = useAppStoreKey('collapsedGroups', (s) => s.has(group.BOTS_GROUP_KEY))
  const activeRoomId = useAppStore(selectActiveBotGroupRoomId)
  const cycleOrigin = useAppStoreFields(cycleOriginFields, selectSidebarCycleOrigin)
  const activeWorkspaceId = activeRoomId === null ? cycleOrigin : null
  const botWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const scoped = useBotWindowScopedLists(windowScoped, scopedClaims)
  // Bots and groups share one list and one order; the folded header shows bots only.
  const { windowClaims, allBots, bots, groups, savedEntries, allEntries, order } = scoped
  const { primaryBotId, primaryHostId, offlineStripDown } = scoped
  const activeGroupId = activeRoomId ? findBotGroupRoom(groups, activeRoomId)?.group.id : null
  const deleteGroup = useBotGroupDelete()
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<BotGroup | 'new' | null>(null)
  const unresolvedClaims = windowScoped
    ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries)
    : []
  const foldersEnabled = !tabScoped
  const listRef = useRef<HTMLDivElement>(null)
  const creation = useSidebarBotCreation({ order, listRef, setNewMenuOpen })
  const hasEntries = savedEntries.length > 0
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot, enabled: showSearch })
  const { open: searchOpen, endForReveal, focusRequest } = search
  const recoveryEnabled = sidebarOpen && !search.showingResults
  // The first-bot card (whose Skip turns bots off) waits until every host has answered this session
  // with no bot: a list loading or kept from before, a failed read or a homeless bot never offers it.
  const knownNoBot = useKnownNoBot(!windowScoped && !hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = !standalone && !tabScoped && savedCollapsed && !searchOpen
  const list = useBotSidebarList(
    savedEntries,
    botWorkspaceId,
    activeWorkspaceId,
    tabScoped,
    foldersEnabled
  )
  const { entries, arranged, grouped, rows, facts, layout } = list
  const canReorder = !search.showingResults
  const canDragFolders =
    canReorder && ((grouped?.rootIds.length ?? 0) > 1 || Boolean(window.api?.ownership?.dropTarget))
  const review = useReviewFolder(onOpenBot)
  const hiddenNotice = list.hiddenBots.size ? (
    <HiddenBotsNotice
      list={list}
      collapsed={collapsed}
      onReview={(items) => review(items, 'hidden')}
    />
  ) : null
  // Stable, so one bot's waiting panes don't re-render every row.
  const reviewBot = useLatestHandler((bot: Bot) =>
    review({ bots: [bot], permissions: list.permissions, rooms: [] }, 'bot')
  )
  const { selectionForEntry, selectedEntries, clearSelection } = useBotSidebarSelection({
    entries,
    activeWorkspaceId: botWorkspaceId,
    activeGroupId
  })
  const fillsWindow = windowScoped && !mixedSidebar
  const onShortcutWorkersChange = useBotWindowShortcutTargetsSync(fillsWindow, entries, collapsed)
  // The + menu unmounts with the folded header's controls; a fold it didn't see must not reopen it on unfold.
  if (collapsed && newMenuOpen) {
    setNewMenuOpen(false)
  }
  const collapseAll = useBotCollapseAll(arranged, savedEntries)
  pending.useDropInactiveBotsReveal()
  // Remember the line at fold time, even if its row hasn't mounted yet.
  const toggleAll = (): void => {
    if (!collapseAll?.allCollapsed) {
      pending.cancelBotsReveal()
      for (const { homeId, lineId } of pending.readActiveBotWorkerLines(savedEntries)) {
        observeBotActiveLine(group.getLineageGroupKey(folderWorkspaceKey(homeId)), lineId, true)
      }
    }
    collapseAll?.toggle()
  }
  const drag = useBotSidebarReorder(
    entries,
    listRef,
    canReorder,
    list.manual,
    list.showOrder,
    grouped
      ? {
          layout,
          rows,
          order,
          visibleEntries: arranged,
          snapshotEntries: list.snapshotEntries,
          selectedEntries,
          clearSelection
        }
      : undefined,
    { selectedEntries, clearSelection },
    windowScoped || list.pinned || list.hiddenBots.size ? allEntries : undefined,
    list.pinned?.listed,
    list.snapshotEntries
  )
  const draggingId = drag.state.draggingGroupId
  const showNoFolder =
    draggingId && grouped && drag.draggedKeys.some((key) => grouped.byKey.has(key))
  const listShown = !collapsed && rows.length > 0
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  cycle.useBotsKeyboardCyclePublication({ entries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = cycle.useBotsActiveHome(botWorkspaceId, entries)
  // The focus watcher catches a newly opened search. An existing empty field leaves the row visible.
  const busy = Boolean(search.showingResults || newMenuOpen || creation.dialog || editingGroup)
  const cancelRename = !sidebarOpen || collapsed || busy || !!focusRequest || !!keyboardPreview
  const { reveal, revealId, handleRenameEntry, renameProps } = useBotSidebarRename(
    listRef,
    listShown,
    savedEntries,
    list.homeWorkers,
    arranged,
    entries,
    foldersEnabled,
    endForReveal,
    focusRequest?.entryId,
    cancelRename
  )
  const toggleBots = (): void => {
    if (!collapsed) {
      pending.cancelBotsReveal()
    }
    if (!search.endForFold()) {
      appStoreActions.toggleCollapsedGroup(group.BOTS_GROUP_KEY)
    }
  }

  const section = (
    // The sidebar's SidebarBotsSplit owns this section's height cap.
    // While searching it fills the held split, so the search area can center an empty result.
    <BotFolderProvider
      startWithFolder={startWithFolder}
      enabled={foldersEnabled}
      listRef={listRef}
      list={list}
      order={order}
      savedEntries={savedEntries}
      selectionForEntry={selectionForEntry}
      endForReveal={endForReveal}
      onNewBotInFolder={creation.openNewInFolder}
    >
      <div
        data-bot-sidebar-section=""
        data-bot-window-sidebar={windowScoped ? '' : undefined}
        data-bot-window-bot-id={primaryBotId}
        data-bot-window-host-id={windowScoped ? primaryHostId : undefined}
        className={cn(
          'flex min-h-0 flex-col',
          // Keep the section's live region between the header and the scrolling rows.
          !fillsWindow &&
            '[[role=status]+&]:contents [&>[data-sidebar-section-header]]:order-first',
          fillsWindow && 'flex-1',
          tabScoped && 'pt-1',
          searchOpen && 'grow'
        )}
      >
        {/* Each folded face is a button of its own above the shared fold button. */}
        {!tabScoped ? (
          <BotSidebarSectionHeader
            windowScoped={windowScoped}
            flushTop={flushTop ?? windowScoped}
            standalone={standalone}
            reorderable={reorderable}
            collapsed={collapsed}
            hiddenAttention={hiddenNotice}
            preview={summarizeBotPreview(list.summaryFacts)}
            toggleBots={toggleBots}
            collapseAll={collapseAll && { ...collapseAll, toggle: toggleAll }}
            searchOpen={searchOpen}
            facts={facts}
            pinned={list.pinned?.reached}
            onOpenBot={onOpenBot}
            onRenameBot={handleRenameEntry}
            hasEntries={hasEntries}
            savedEntries={savedEntries}
            searchButtonRef={search.buttonRef}
            onToggleSearch={search.toggleOpen}
            showSearch={showSearch}
            newMenuOpen={newMenuOpen}
            onNewMenuOpenChange={setNewMenuOpen}
            canCreateGroup={bots.length >= 2}
            onNewBot={creation.openNew}
            onImport={creation.openImport}
            onNewGroup={() => setEditingGroup('new')}
          />
        ) : null}
        {!collapsed && offlineStripDown ? (
          <BotWindowOfflineStrip down={offlineStripDown} botName={bots[0]?.name} />
        ) : null}
        <BotSidebarSearchHost
          search={search}
          isDragArmed={drag.isDragArmed}
          fillHeight={fillsWindow}
          panel={{
            entries: list.searchable,
            allEntries: savedEntries,
            bots: allBots,
            onRenameEntry: handleRenameEntry,
            onManageGroupMembers: setEditingGroup
          }}
        >
          <BotsRevealProvider value={reveal}>
            <div
              ref={listRef}
              data-bot-sidebar-list=""
              data-bot-window-chat-list={windowScoped ? '' : undefined}
              className={cn(
                'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
                fillsWindow && 'flex-1',
                (list.shown || hasRequests || unresolvedClaims.length > 0) && 'pb-1 px-1',
                collapsed && 'hidden'
              )}
            >
              {/* Shares offered to this account sit first, where each agent will join the list. */}
              {collapsed || windowScoped ? null : <SharedBotRequestRows />}
              {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
              {collapsed ? null : (
                <>
                  {!arranged.length && savedEntries.length > list.hiddenBots.size && (
                    <BotSidebarFilterHint focusRef={search.buttonRef} />
                  )}
                  {hiddenNotice}
                  {!hasEntries && !hasRequests && !windowScoped && knownNoBot && (
                    <SidebarBotsEmptyState onNewBot={creation.openNew} />
                  )}
                  <BotPinnedHeader list={list} onReview={review} />
                  {rows.length > 0 ? (
                    <BotSidebarVirtualRows
                      gapBefore={list.topCount}
                      getPendingEntry={
                        recoveryEnabled ? BotEntry.WithFallback.getPending : undefined
                      }
                      entries={rows}
                      draggingId={draggingId}
                      drag={drag.listDrag}
                      revealId={revealId}
                      previewId={keyboardPreview?.botEntryKey}
                      renderEntry={(entry, index, fallback, previewRef) => {
                        if (entry.kind === 'folder') {
                          const onPointerDown = (event: React.PointerEvent<HTMLElement>) =>
                            drag.onHandlePointerDown(event, entry.id)
                          return (
                            <BotFolderRow
                              row={entry}
                              permissions={list.permissions}
                              onReview={review}
                              filtered={entry.folder.keys.some((key) => list.savedIds.has(key))}
                              showFilterHint={
                                arranged.length > 0 &&
                                (!list.hiddenBots.size ||
                                  entry.folder.keys.some(
                                    (key) => list.savedIds.has(key) && !list.hiddenBots.has(key)
                                  ))
                              }
                              dragging={draggingId === entry.id}
                              onPointerDown={canDragFolders ? onPointerDown : undefined}
                            />
                          )
                        }
                        const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
                        const dragIndex = canReorder ? index - list.topCount : undefined
                        const rename = renameProps(entry.id)
                        const folder = list.folderOf(entry.id)
                        const wrap = (child: React.ReactNode) =>
                          folder ? (
                            <div data-bot-parent-folder={folder.id} className="pl-3">
                              {child}
                            </div>
                          ) : (
                            child
                          )
                        if (entry.kind === 'group') {
                          return wrap(
                            <BotSidebarDragFrame
                              id={entry.id}
                              dragIndex={dragIndex}
                              rowRef={rowRef}
                            >
                              <BotGroupRow
                                group={entry.group}
                                home={entry.home}
                                members={botGroupMemberBots(entry.group, allBots)}
                                isActive={!keyboardPreview && activeGroupId === entry.group.id}
                                onOpen={onOpenBot}
                                onManageMembers={() => setEditingGroup(entry.group)}
                                onDelete={() => void deleteGroup(entry.group)}
                                dragHandle={canReorder}
                                {...rename}
                                selection={selectionForEntry(entry)}
                              />
                            </BotSidebarDragFrame>
                          )
                        }
                        const props = {
                          bot: entry.bot,
                          asks: list.permissions.get(botRefKey(entry.bot))?.length ?? 0,
                          elsewhere: list.elsewhere.get(entry.id),
                          home: entry.home,
                          rowRef,
                          isActive: isActiveHome(entry.bot, entry.home.id),
                          isPreviewed: keyboardPreview?.botEntryKey === entry.id,
                          onOpen: onOpenBot,
                          dragIndex,
                          alwaysExpanded: tabScoped,
                          ignoreSleepingWorkers: tabScoped,
                          onShortcutWorkersChange,
                          onReview: reviewBot,
                          ...rename,
                          selection: selectionForEntry(entry)
                        }
                        if (EagerEntry) {
                          return wrap(<EagerEntry {...props} />)
                        }
                        if (!recoveryEnabled && !BotEntry.isLoaded()) {
                          return fallback
                        }
                        const loading = { fallback, recoveryEnabled }
                        return wrap(<BotEntryWithFallback {...loading} {...props} />)
                      }}
                    />
                  ) : null}
                  {unresolvedClaims.map(({ claim, bot }) => (
                    <BotWindowUnresolvedBotRow
                      key={`${claim.hostId}|${claim.botId}`}
                      claim={claim}
                      bot={bot}
                    />
                  ))}
                  {showNoFolder && (
                    <div
                      data-bot-no-folder=""
                      className="sticky bottom-0 z-10 flex h-8 shrink-0 items-center justify-center gap-2 rounded-md border border-dashed border-worktree-sidebar-border bg-worktree-sidebar text-sm text-worktree-sidebar-foreground"
                    >
                      <FolderMinus className="size-4" />
                      {t('bots.folders.none', 'No folder')}
                    </div>
                  )}
                  {!grouped && draggingId !== null && drag.dropIndicatorY !== null ? (
                    <WorktreeSidebarDropIndicator y={drag.dropIndicatorY} />
                  ) : null}
                </>
              )}
            </div>
          </BotsRevealProvider>
        </BotSidebarSearchHost>
        {creation.dialog ? (
          <LazyBotCreationDialog {...creation.dialog} onOpened={onOpenBot} />
        ) : null}
        {editingGroup ? (
          <LazyBotGroupMembersDialog
            group={editingGroup === 'new' ? undefined : editingGroup}
            availableBots={windowScoped && editingGroup === 'new' ? bots : undefined}
            onClose={() => setEditingGroup(null)}
          />
        ) : null}
      </div>
    </BotFolderProvider>
  )
  return <BotSidebarDragContext value={canReorder ? drag : null}>{section}</BotSidebarDragContext>
}
