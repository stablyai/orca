import React, { useCallback, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import * as group from '../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-folds'
import { getBotSidebarFolderGroupKey } from '../../../../shared/bots/bot-sidebar-folders'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { BotSidebarTreeEntry } from './BotSidebarTreeEntry'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'
import { useBotSidebarEntries } from './use-bot-sidebar-entries'
import { summarizeBotPreview } from '../../../../shared/bots/bot-collapsed-preview'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import * as pending from '../sidebar/worktree-list/navigation/pending-reveal-inputs'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
import { useBotSidebarRename } from './use-bot-sidebar-rename'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { useBotSidebarDragging } from './use-bot-sidebar-interactions'
import { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import { useBotSidebarDialogs } from './use-bot-sidebar-dialogs'
import {
  BOT_SIDEBAR_FOLDER_ROOT_TARGET,
  BOT_SIDEBAR_LEAVE_GROUP_TARGET
} from './bot-sidebar-drop-targets'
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
const activeGroupFields = [
  ...cycleOriginFields,
  'activeGroupIdByWorktree',
  'groupsByWorktree',
  'unifiedTabsByWorktree'
] as const

/** Lists bots from this computer and paired servers in the sidebar. */
export function SidebarBotsSectionContent({
  Entry: EagerEntry,
  sidebarOpen = true,
  onOpenBot,
  reorderable = false,
  windowScoped = false,
  tabScoped = false,
  scopedClaims
}: SidebarBotsSectionProps & {
  sidebarOpen?: boolean
  Entry?: React.ComponentType<React.ComponentProps<typeof BotEntry>>
}): React.JSX.Element {
  const t = useTranslate()
  const hasRequests = useSharedBotRequests(!windowScoped).length > 0 && !windowScoped
  const savedCollapsed = useAppStoreKey('collapsedGroups', (s) => s.has(group.BOTS_GROUP_KEY))
  const activeRoomId = useAppStoreFields(activeGroupFields, selectActiveBotGroupRoomId)
  const cycleOrigin = useAppStoreFields(cycleOriginFields, selectSidebarCycleOrigin)
  const activeWorkspaceId = activeRoomId === null ? cycleOrigin : null
  const botWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const { windowClaims, allBots, bots, groups, primaryBotId, primaryHostId, offlineStripDown } =
    useBotWindowScopedLists(windowScoped, scopedClaims)
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const activeGroup = activeRoomId ? findBotGroupRoom(groups, activeRoomId)?.group : undefined
  const activeGroupId = activeGroup ? botSidebarEntryKey(activeGroup) : null
  const deleteGroup = useBotGroupDelete()
  const {
    busy: dialogOpen,
    dialogs,
    setCreation,
    setEditingGroup,
    removeLink,
    setFolderDialog
  } = useBotSidebarDialogs(onOpenBot, windowScoped ? bots : undefined)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const openNewBot = (): void => {
    setNewMenuOpen(false)
    setCreation('new')
  }
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = useMemo(
    () => (windowScoped ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries) : []),
    [windowScoped, windowClaims, bots, savedEntries]
  )
  const { entries, facts, savedHomeWorkers } = useBotSidebarEntries(
    savedEntries,
    activeWorkspaceId,
    botWorkspaceId,
    tabScoped
  )
  const rows = useBotSidebarFolderRows({
    entries,
    groups,
    bots: tabScoped ? allBots : bots,
    facts,
    windowScoped
  })
  const { treeRows, membersByGroup, folderSummaries, bodyLocationByBotKey, sectionEndIndices } =
    rows
  const groupsByKey = useMemo(
    () => new Map(groups.map((room) => [botSidebarEntryKey(room), room])),
    [groups]
  )
  const visibleEntries = useMemo(
    () => treeRows.flatMap((row) => (row.kind === 'entry' ? [row.entry] : [])),
    [treeRows]
  )
  const listRef = useRef<HTMLDivElement>(null)
  const leaveTargetRef = useRef<HTMLDivElement>(null)
  const folderRootTargetRef = useRef<HTMLDivElement>(null)
  const getListScope = useCallback(() => listRef.current, [])
  const hasEntries = savedEntries.length > 0
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot, enabled: showSearch })
  const { open: searchOpen, endForReveal, focusRequest } = search
  const recoveryEnabled = sidebarOpen && !search.showingResults
  const { selectedEntryKeys, selectionForEntry } = useBotSidebarSelection({
    entries: visibleEntries,
    activeWorkspaceId: botWorkspaceId,
    activeGroupId,
    getListScope,
    searchOpen
  })
  const manualOrder = useAppStoreKey('botSidebarView', (view) => view.sortBy === 'manual')
  const { entryDrag, folderDrag, entryDragProps, folderDragProps, leaveGroup, folderRootTarget } =
    useBotSidebarDragging({
      rows,
      manualOrder,
      searchOpen,
      selectedEntryKeys,
      getListScope,
      leaveTargetRef,
      folderRootTargetRef,
      onCreateGroup: (initialMembers) => setEditingGroup({ creating: true, initialMembers }),
      onRemoveLink: removeLink
    })
  // The first-bot card (whose Skip turns bots off) waits until every host has answered this session
  // with no bot: a list loading or kept from before, a failed read or a homeless bot never offers it.
  const knownNoBot = useKnownNoBot(!windowScoped && !hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = !tabScoped && savedCollapsed && !searchOpen
  const onShortcutWorkersChange = useBotWindowShortcutTargetsSync(windowScoped, entries, collapsed)
  // The + menu unmounts with the folded header's controls; a fold it didn't see must not reopen it on unfold.
  if (collapsed && newMenuOpen) {
    setNewMenuOpen(false)
  }
  const collapseAll = useBotCollapseAll(entries, savedEntries)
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
  const listShown = !collapsed && treeRows.length > 0
  const onlyBot = windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  cycle.useBotsKeyboardCyclePublication({ entries: visibleEntries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = cycle.useBotsActiveHome(botWorkspaceId, visibleEntries)
  const { reveal, pendingRenameKey, handleRenameEntry, onRenameConsumed } = useBotSidebarRename({
    listRef,
    listShown,
    savedEntries,
    savedHomeWorkers,
    entries,
    endForReveal,
    windowScoped,
    cancelRename:
      !sidebarOpen ||
      collapsed ||
      Boolean(search.showingResults || newMenuOpen || dialogOpen || focusRequest || keyboardPreview)
  })
  const revealId = pendingRenameKey ?? focusRequest?.entryId ?? reveal.request?.target.entryKey
  const handleNewFolder = (entryKeys: readonly string[]): void =>
    setFolderDialog({ type: 'moveEntriesToNewFolder', entryKeys })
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
    <div
      data-bot-window-sidebar={windowScoped ? '' : undefined}
      data-bot-window-bot-id={primaryBotId}
      data-bot-window-host-id={windowScoped ? primaryHostId : undefined}
      className={cn(
        'flex min-h-0 flex-col',
        // Keep the section's live region between the header and the scrolling rows.
        !windowScoped && '[[role=status]+&]:contents [&>[data-sidebar-section-header]]:order-first',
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
          onNewGroup={() => setEditingGroup({ creating: true })}
          onNewFolder={
            windowScoped ? undefined : () => setFolderDialog({ type: 'create', parentId: null })
          }
          leaveGroup={leaveGroup}
          leaveTargetRef={leaveTargetRef}
          leaveTargetActive={entryDrag.state.dropTargetId === BOT_SIDEBAR_LEAVE_GROUP_TARGET}
          folderRootTarget={folderRootTarget}
          folderRootTargetRef={folderRootTargetRef}
          folderRootTargetActive={folderDrag.state.dropTargetId === BOT_SIDEBAR_FOLDER_ROOT_TARGET}
        />
      ) : null}
      {!collapsed && offlineStripDown ? <BotWindowOfflineStrip down={offlineStripDown} /> : null}
      <BotSidebarSearchHost
        search={search}
        fillHeight={windowScoped}
        panel={{
          entries,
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
            aria-multiselectable={visibleEntries.length > 1 || undefined}
            className={cn(
              'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
              windowScoped && 'flex-1',
              (treeRows.length > 0 || hasRequests || unresolvedClaims.length > 0) && 'pb-1 px-1',
              collapsed && 'hidden'
            )}
          >
            {/* Shares offered to this account sit first, where each agent will join the list. */}
            {collapsed || windowScoped ? null : <SharedBotRequestRows />}
            {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
            {!collapsed && hasEntries && treeRows.length === 0 ? (
              <div className="px-4 text-xs text-muted-foreground">
                {t('bots.options.noneMatch', 'No bots match these filters.')}
              </div>
            ) : null}
            {!collapsed &&
            !treeRows.length &&
            !unresolvedClaims.length &&
            !hasRequests &&
            knownNoBot ? (
              <SidebarBotsEmptyState onNewBot={openNewBot} />
            ) : null}
            {listShown ? (
              <BotSidebarVirtualRows
                getPendingEntry={recoveryEnabled ? BotEntry.WithFallback.getPending : undefined}
                entries={treeRows}
                draggingId={entryDrag.state.draggingGroupId ?? folderDrag.state.draggingGroupId}
                revealId={revealId}
                sectionEndIndices={sectionEndIndices}
                previewId={keyboardPreview?.botEntryKey}
                renderEntry={(row, index, fallback, previewRef, sectionBottom) => (
                  <BotSidebarTreeEntry
                    row={row}
                    rowRef={focusRequest?.refFor(row.id) ?? previewRef}
                    drag={entryDragProps(row, manualOrder ? sectionBottom : undefined)}
                    folderDrag={folderDragProps(row, index, sectionBottom)}
                    dropTarget={
                      entryDrag.state.dropTargetId === row.id ||
                      folderDrag.state.dropTargetId === row.id
                    }
                    onOpen={onOpenBot}
                    onFolderAction={setFolderDialog}
                    onToggleFolder={(id) =>
                      appStoreActions.toggleCollapsedGroup(getBotSidebarFolderGroupKey(id))
                    }
                    onToggleGroup={(id) =>
                      appStoreActions.toggleCollapsedGroup(getBotSidebarGroupFoldKey(id))
                    }
                    onManageMembers={setEditingGroup}
                    onRemoveLink={removeLink}
                    onDeleteGroup={(room) => void deleteGroup(room)}
                    groupsByKey={groupsByKey}
                    membersByGroup={membersByGroup}
                    activeGroupId={keyboardPreview ? null : activeGroupId}
                    isActiveHome={isActiveHome}
                    pendingRenameKey={pendingRenameKey}
                    onRenameConsumed={onRenameConsumed}
                    folderSummaries={folderSummaries}
                    selection={row.kind === 'entry' ? selectionForEntry(row.entry) : undefined}
                    onNewFolder={windowScoped ? undefined : handleNewFolder}
                    alwaysExpanded={onlyBot}
                    ignoreSleepingWorkers={tabScoped}
                    onShortcutWorkersChange={onShortcutWorkersChange}
                    bodyLocationByBotKey={bodyLocationByBotKey}
                    renderBot={(props) => {
                      if (EagerEntry) {
                        return <EagerEntry {...props} />
                      }
                      if (!recoveryEnabled && !BotEntry.isLoaded()) {
                        return fallback
                      }
                      return (
                        <BotEntry.WithFallback
                          fallback={fallback}
                          recoveryEnabled={recoveryEnabled}
                          {...props}
                        />
                      )
                    }}
                  />
                )}
              />
            ) : null}
            {collapsed
              ? null
              : unresolvedClaims.map(({ claim, bot }) => (
                  <BotWindowUnresolvedBotRow
                    key={`${claim.hostId}|${claim.botId}`}
                    claim={claim}
                    bot={bot}
                  />
                ))}
            {!collapsed &&
            entryDrag.state.draggingGroupId !== null &&
            entryDrag.state.dropIndicatorY !== null ? (
              <WorktreeSidebarDropIndicator y={entryDrag.state.dropIndicatorY} />
            ) : null}
            {!collapsed &&
            folderDrag.state.draggingGroupId !== null &&
            folderDrag.state.dropIndicatorY !== null ? (
              <WorktreeSidebarDropIndicator y={folderDrag.state.dropIndicatorY} />
            ) : null}
          </div>
        </BotsRevealProvider>
      </BotSidebarSearchHost>
      {dialogs}
    </div>
  )
}
