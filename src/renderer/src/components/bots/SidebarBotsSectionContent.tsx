import { FolderMinus } from 'lucide-react'
import { BotSidebarFilterHint } from './BotSidebarFilterHint'
import { useBotSidebarRename } from './use-bot-sidebar-rename'
import { BotFolderRow } from './BotFolderRow'
import { BotFolderProvider } from './BotFolderProvider'
import { useBotSidebarList } from './use-bot-sidebar-list'
import { useReviewFolder } from './use-review-folder'
import React, { useMemo, useRef, useState } from 'react'
import { MinimizedClones } from '@/components/sidebar/project-admission/dialog/MinimizedClones'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import * as group from '../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { botGroupMemberBots } from '../../../../shared/bots/bot-group-roster'
import { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotGroupRow } from './BotGroupRow'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'

import { LazyBotGroupMembersDialog, LazyBotCreationDialog } from './lazy-bot-dialogs'
import { summarizeBotPreview } from '../../../../shared/bots/bot-collapsed-preview'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import * as pending from '../sidebar/worktree-list/navigation/pending-reveal-inputs'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import { useBotSidebarSelection } from './use-bot-sidebar-selection'
import { BotWindowOfflineStrip, BotWindowUnresolvedBotRow } from './BotWindowOfflineRows'
import {
  collectUnresolvedBotWindowClaims,
  useBotWindowScopedLists,
  useBotWindowShortcutTargetsSync
} from './bot-window-scope'
import { appStoreActions } from '@/store/actions'
import * as cycle from './bots-keyboard-cycle-publication'

const BotEntry = lazyWithPreload(
  () => import('./BotSidebarEntry').then((module) => ({ default: module.BotSidebarEntry })),
  { reloadKey: 'bot-sidebar-entry' }
)

const cycleOriginFields = ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'] as const

/** Lists bots from this computer and paired servers in the sidebar. */
export function SidebarBotsSectionContent({
  Entry: EagerEntry,
  startWithFolder = false,
  sidebarOpen = true,
  onOpenBot,
  reorderable = false,
  windowScoped = false,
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
  const { windowClaims, allBots, bots, groups, primaryBotId, primaryHostId, offlineStripDown } =
    useBotWindowScopedLists(windowScoped, scopedClaims)
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const activeGroupId = activeRoomId ? findBotGroupRoom(groups, activeRoomId)?.group.id : null
  const deleteGroup = useBotGroupDelete()
  const [creation, setCreation] = useState<'new' | 'import' | null>(null)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const openNewBot = (): void => {
    setNewMenuOpen(false)
    setCreation('new')
  }
  const [editingGroup, setEditingGroup] = useState<BotGroup | 'new' | null>(null)
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = windowScoped
    ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries)
    : []
  const foldersEnabled = !windowScoped && !tabScoped
  const listRef = useRef<HTMLDivElement>(null)
  const hasEntries = savedEntries.length > 0
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot, enabled: showSearch })
  const { open: searchOpen, endForReveal, focusRequest } = search
  const recoveryEnabled = sidebarOpen && !search.showingResults
  const windowDrag = !searchOpen && Boolean(window.api?.ownership?.dropTarget)
  // The first-bot card (whose Skip turns bots off) waits until every host has answered this session
  // with no bot: a list loading or kept from before, a failed read or a homeless bot never offers it.
  const knownNoBot = useKnownNoBot(!windowScoped && !hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = !tabScoped && savedCollapsed && !searchOpen
  const list = useBotSidebarList(
    savedEntries,
    botWorkspaceId,
    activeWorkspaceId,
    tabScoped,
    foldersEnabled
  )
  const { entries, arranged, grouped, rows, facts, layout } = list
  const canReorder = list.manual && !searchOpen
  const draggable = canReorder || (!searchOpen && layout.folders.length > 0)
  const canDragFolders =
    !searchOpen && (list.manual ? (grouped?.rootIds.length ?? 0) : layout.folders.length) > 1
  const review = useReviewFolder(onOpenBot)
  const { selectionForEntry, selectedEntries, clearSelection } = useBotSidebarSelection({
    entries,
    activeWorkspaceId: botWorkspaceId,
    activeGroupId
  })
  const onShortcutWorkersChange = useBotWindowShortcutTargetsSync(windowScoped, entries, collapsed)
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
    grouped && draggable ? { layout, savedEntries, selectedEntries, clearSelection } : undefined
  )
  const draggingId = drag.state.draggingGroupId
  const showNoFolder =
    draggingId && grouped && drag.draggedKeys.some((key) => grouped.byKey.has(key))
  const listShown = !collapsed && rows.length > 0
  const onlyBot = windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  cycle.useBotsKeyboardCyclePublication({ entries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = cycle.useBotsActiveHome(botWorkspaceId, entries)
  // The focus watcher catches a newly opened search. An existing empty field leaves the row visible.
  const busy = Boolean(search.showingResults || newMenuOpen || creation || editingGroup)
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
  const collapseLabel = collapsed
    ? t('bots.section.expand', 'Expand Bots')
    : t('bots.section.collapse', 'Collapse Bots')

  return (
    // The sidebar's SidebarBotsSplit owns this section's height cap.
    // While searching it fills the held split, so the search area can center an empty result.
    <BotFolderProvider
      startWithFolder={startWithFolder}
      enabled={foldersEnabled}
      listRef={listRef}
      layout={layout}
      manualRootIds={list.manual ? grouped?.rootIds : undefined}
      savedEntries={savedEntries}
      selectionForEntry={selectionForEntry}
      endForReveal={endForReveal}
    >
      <div
        data-bot-window-sidebar={windowScoped ? '' : undefined}
        data-bot-window-bot-id={primaryBotId}
        data-bot-window-host-id={windowScoped ? primaryHostId : undefined}
        className={cn(
          'flex min-h-0 flex-col',
          // Keep the section's live region between the header and the scrolling rows.
          !windowScoped &&
            '[[role=status]+&]:contents [&>[data-sidebar-section-header]]:order-first',
          windowScoped && 'flex-1',
          tabScoped && 'pt-1',
          searchOpen && 'grow'
        )}
      >
        {/* Each folded face is a button of its own above the shared fold button. */}
        {!tabScoped ? (
          <BotSidebarSectionHeader
            windowScoped={windowScoped}
            reorderable={reorderable}
            collapsed={collapsed}
            collapseLabel={collapseLabel}
            preview={summarizeBotPreview(facts)}
            toggleBots={toggleBots}
            collapseAll={collapseAll && { ...collapseAll, toggle: toggleAll }}
            searchOpen={searchOpen}
            facts={facts}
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
            onNewBot={openNewBot}
            onImport={() => setCreation('import')}
            onNewGroup={() => setEditingGroup('new')}
          />
        ) : null}
        {windowScoped && <MinimizedClones />}
        {!collapsed && offlineStripDown ? <BotWindowOfflineStrip down={offlineStripDown} /> : null}
        <BotSidebarSearchHost
          search={search}
          fillHeight={windowScoped}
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
              data-bot-window-chat-list={windowScoped ? '' : undefined}
              className={cn(
                'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
                windowScoped && 'flex-1',
                (rows.length > 0 || hasRequests || unresolvedClaims.length > 0) && 'pb-1 px-1',
                collapsed && 'hidden'
              )}
            >
              {/* Shares offered to this account sit first, where each agent will join the list. */}
              {collapsed || windowScoped ? null : <SharedBotRequestRows />}
              {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
              {collapsed ? null : (
                <>
                  {hasEntries && !arranged.length && (
                    <BotSidebarFilterHint focusRef={search.buttonRef} />
                  )}
                  {!hasEntries && !hasRequests && !windowScoped && knownNoBot && (
                    <SidebarBotsEmptyState onNewBot={openNewBot} />
                  )}
                  {rows.length > 0 ? (
                    <BotSidebarVirtualRows
                      getPendingEntry={
                        recoveryEnabled ? BotEntry.WithFallback.getPending : undefined
                      }
                      entries={rows}
                      draggingId={draggingId}
                      revealId={revealId}
                      previewId={keyboardPreview?.botEntryKey}
                      renderEntry={(entry, index, fallback, previewRef) => {
                        const onPointerDown = (event: React.PointerEvent<HTMLElement>) =>
                          drag.onHandlePointerDown(event, entry.id)
                        if (entry.kind === 'folder') {
                          return (
                            <BotFolderRow
                              row={entry}
                              permissions={list.permissions}
                              onReview={review}
                              filtered={entry.folder.keys.some((key) => list.savedIds.has(key))}
                              showFilterHint={arranged.length > 0}
                              dragging={draggingId === entry.id}
                              onPointerDown={canDragFolders ? onPointerDown : undefined}
                            />
                          )
                        }
                        const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
                        const entryDrag: BotSidebarEntryDrag | undefined =
                          draggable || (windowDrag && entry.kind === 'bot')
                            ? {
                                index,
                                dragging: draggingId === entry.id,
                                settling: draggingId !== null,
                                offset: drag.offsets?.get(entry.id) ?? 0,
                                onPointerDown
                              }
                            : undefined
                        const rename = renameProps(entry.id)
                        const folder = grouped?.byKey.get(entry.id)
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
                            <BotSidebarDragFrame id={entry.id} drag={entryDrag} rowRef={rowRef}>
                              <BotGroupRow
                                group={entry.group}
                                home={entry.home}
                                members={botGroupMemberBots(
                                  entry.group,
                                  tabScoped ? allBots : bots
                                )}
                                isActive={!keyboardPreview && activeGroupId === entry.group.id}
                                onOpen={onOpenBot}
                                onManageMembers={() => setEditingGroup(entry.group)}
                                onDelete={() => void deleteGroup(entry.group)}
                                dragHandle={draggable}
                                {...rename}
                                selection={selectionForEntry(entry)}
                              />
                            </BotSidebarDragFrame>
                          )
                        }
                        const props = {
                          bot: entry.bot,
                          home: entry.home,
                          rowRef,
                          isActive: isActiveHome(entry.bot, entry.home.id),
                          onOpen: onOpenBot,
                          drag: entryDrag,
                          alwaysExpanded: onlyBot,
                          ignoreSleepingWorkers: tabScoped,
                          onShortcutWorkersChange,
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
                        return wrap(<BotEntry.WithFallback {...loading} {...props} />)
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
                  {!grouped && draggingId !== null && drag.state.dropIndicatorY !== null ? (
                    <WorktreeSidebarDropIndicator y={drag.state.dropIndicatorY} />
                  ) : null}
                </>
              )}
            </div>
          </BotsRevealProvider>
        </BotSidebarSearchHost>
        {creation ? (
          <LazyBotCreationDialog
            mode={creation}
            onClose={() => setCreation(null)}
            onCreated={onOpenBot}
            onImport={() => setCreation('import')}
          />
        ) : null}
        {editingGroup ? (
          <LazyBotGroupMembersDialog
            group={editingGroup === 'new' ? undefined : editingGroup}
            availableBots={windowScoped ? bots : undefined}
            onClose={() => setEditingGroup(null)}
          />
        ) : null}
      </div>
    </BotFolderProvider>
  )
}
