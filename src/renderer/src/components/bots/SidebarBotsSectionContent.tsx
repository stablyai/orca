import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import * as group from '../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { watchPendingSidebarRename } from '@/components/sidebar/worktree-list/navigation/watch-pending-sidebar-rename'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  botSidebarEntryKey,
  getHostKeyedBotSidebarEntries,
  poppedOutBotEntryKeys
} from './bot-sidebar-entry-keys'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'
import { LazyBotGroupMembersDialog, LazyBotCreationDialog } from './lazy-bot-dialogs'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import {
  botPreviewSignal,
  summarizeBotPreview
} from '../../../../shared/bots/bot-collapsed-preview'
import {
  filterEntriesByBotSidebarTab,
  isEntryVisibleInBotSidebarTab,
  selectBotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import { BotSidebarEntriesList, type BotSidebarEntryComponent } from './BotSidebarEntriesList'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { BotSidebarTabsBar } from './BotSidebarTabsBar'
import { BotSidebarTabDialogs } from './BotSidebarTabDialogs'
import { BotSidebarTabActionsProvider } from './BotSidebarTabMenuSub'
import { useBotSidebarTabsController } from './use-bot-sidebar-tabs-controller'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import * as pending from '../sidebar/worktree-list/navigation/pending-reveal-inputs'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import { BotsRevealProvider, type BotsRevealRequest } from './bots-sidebar-reveal-context'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import { useBotSidebarSelection } from './use-bot-sidebar-selection'
import { BotWindowOfflineStrip } from './BotWindowOfflineRows'
import {
  collectUnresolvedBotWindowClaims,
  useBotWindowScopedLists,
  useBotWindowShortcutTargetsSync
} from './bot-window-scope'
import { appStoreActions } from '@/store/actions'
import * as cycle from './bots-keyboard-cycle-publication'

const cycleOriginFields = ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'] as const

// The live reveal still scrolls, but its completion must no longer start an editor.
function cancelWorkerRename(request: BotsRevealRequest | null): void {
  if (request?.beginRename) {
    request.beginRename = false
  }
}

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
  Entry?: BotSidebarEntryComponent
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
  const [pendingRenameKey, setPendingRenameKey] = useState<string | null>(null)
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = windowScoped
    ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries)
    : []
  // Compute home & worker statuses once and share across sorting and folded preview.
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = poppedOutBotEntryKeys(savedEntries, ownershipIndex)
  const savedHomeBots = savedEntries.map((entry) => ({
    home: entry.home,
    bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
  }))
  const homeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = new Map(
    savedEntries.map(({ home }, i) => [getFolderWorkspaceHostIdentity(home), homeWorkers[i]!])
  )
  const savedRows = savedEntries.filter((e) => e.kind === 'bot')
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = new Map(savedFacts.map((f) => [botSidebarEntryKey(f.bot), f.sortSignal]))
  // Hide sleeping bots keeps the open bot and any popped-out bot (it is open in another window, §4.1).
  const asleepIds = new Set<string>()
  for (const fact of savedFacts) {
    const key = botSidebarEntryKey(fact.bot)
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const sleeping = botPreviewSignal(fact) === null && !poppedOutEntryKeys.has(key)
    const workers = homeWorkersByHostIdentity.get(home)?.workers
    const away = botWorkspaceId !== folderWorkspaceKey(fact.home.id)
    if (sleeping && away && !workers?.some((w) => w.id === activeWorkspaceId)) {
      asleepIds.add(key)
    }
  }
  const arrangedEntries = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  const showTabs = !windowScoped && !tabScoped
  const botSidebarTabs = useAppStoreKey('botSidebarTabs')
  const entries = useMemo(
    () =>
      showTabs ? filterEntriesByBotSidebarTab(arrangedEntries, botSidebarTabs) : arrangedEntries,
    [showTabs, arrangedEntries, botSidebarTabs]
  )
  const selectionForEntry = useBotSidebarSelection({
    entries,
    activeWorkspaceId: botWorkspaceId,
    activeGroupId
  })
  const listRef = useRef<HTMLDivElement>(null)
  const tabDropCommitRef = useRef<((event: PointerEvent, entryId: string) => boolean) | null>(null)
  const hasEntries = savedEntries.length > 0
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({
    listRef,
    savedEntries,
    onOpenBot,
    enabled: showSearch,
    tabFilteringEnabled: showTabs
  })
  const { open: searchOpen, endForReveal, focusRequest } = search
  const recoveryEnabled = sidebarOpen && !search.showingResults
  const windowDrag = !searchOpen && Boolean(window.api?.ownership?.dropTarget)
  // Only the saved order can be dragged, as for workspaces.
  const draggable = useAppStoreKey('botSidebarView', (s) => s.sortBy === 'manual') && !searchOpen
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
  const factById = new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
  const facts = arrangedEntries.flatMap((entry) => factById.get(entry.id) ?? [])
  // Bots reorder through the project-group header drag: one root bucket, each bot's order saved on its host.
  const drag = useBotSidebarReorder(
    entries,
    arrangedEntries,
    listRef,
    draggable,
    showTabs ? tabDropCommitRef : undefined
  )
  const tabsController = useBotSidebarTabsController({
    savedEntries,
    arrangedEntries,
    botFacts: facts,
    homeWorkersByHostIdentity,
    manualDraggingId: drag.state.draggingGroupId,
    tabDropCommitRef,
    searchOpen: searchOpen || !showTabs
  })
  const listShown = !collapsed && entries.length > 0
  const onlyBot = windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, homeWorkers, () => {
    endForReveal()
    setPendingRenameKey(null)
    const target = readSidebarRevealTarget()
    if (
      showTabs &&
      target.section === 'bots' &&
      !isEntryVisibleInBotSidebarTab(useAppStore.getState().botSidebarTabs, target.entryKey)
    ) {
      appStoreActions.setBotSidebarTabs((current) => selectBotSidebarTab(current, null))
    }
  })
  const revealId = pendingRenameKey ?? focusRequest?.entryId ?? reveal.request?.target.entryKey
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  cycle.useBotsKeyboardCyclePublication({ entries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = cycle.useBotsActiveHome(botWorkspaceId, entries)
  const handleRenameEntry = (entryKey: string): void => {
    cancelWorkerRename(reveal.request)
    endForReveal()
    setPendingRenameKey(entryKey)
    const state = useAppStore.getState()
    if (showTabs && !isEntryVisibleInBotSidebarTab(state.botSidebarTabs, entryKey)) {
      appStoreActions.setBotSidebarTabs((current) => selectBotSidebarTab(current, null))
    }
    if (state.collapsedGroups.has(group.BOTS_GROUP_KEY)) {
      appStoreActions.toggleCollapsedGroup(group.BOTS_GROUP_KEY)
    }
  }
  // The focus watcher catches a newly opened search. An existing empty field leaves the row visible.
  const busy = Boolean(
    search.showingResults ||
    newMenuOpen ||
    creation ||
    editingGroup ||
    tabsController.tabDialog ||
    tabsController.manageTabsOpen
  )
  const cancelRename = !sidebarOpen || collapsed || busy || !!focusRequest || !!keyboardPreview
  if (pendingRenameKey && (cancelRename || !entries.some((e) => e.id === pendingRenameKey))) {
    setPendingRenameKey(null)
  }
  useLayoutEffect(() => {
    const list = listRef.current
    const worker = reveal.request
    if (worker?.beginRename && list) {
      if (cancelRename) {
        return cancelWorkerRename(worker)
      }
      const getWorker = () => findBotsRevealElement(list, worker.target, 3)
      return watchPendingSidebarRename(getWorker, () => cancelWorkerRename(worker))
    }
    if (!pendingRenameKey || !list) {
      return
    }
    botSidebarVirtualScrollers.get(list)?.(pendingRenameKey)
    const getRow = () => findBotsRevealElement(list, { entryKey: pendingRenameKey }, 1)
    return watchPendingSidebarRename(getRow, () => setPendingRenameKey(null))
  }, [pendingRenameKey, reveal.request, cancelRename])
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
    <BotSidebarTabActionsProvider value={showTabs ? tabsController.tabActions : null}>
      {/* The sidebar's SidebarBotsSplit owns this section's height cap.
          While searching it fills the held split, so the search area can center an empty result. */}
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
            canCreateTab={showTabs ? tabsController.canCreateTab : undefined}
            onNewBot={openNewBot}
            onImport={() => setCreation('import')}
            onNewGroup={() => setEditingGroup('new')}
            onNewTab={showTabs ? () => tabsController.setTabDialog({ mode: 'create' }) : undefined}
          />
        ) : null}
        {!collapsed && offlineStripDown ? <BotWindowOfflineStrip down={offlineStripDown} /> : null}
        <BotSidebarSearchHost
          search={search}
          fillHeight={windowScoped}
          panel={{
            entries: arrangedEntries,
            allEntries: savedEntries,
            bots,
            onRenameEntry: handleRenameEntry,
            onManageGroupMembers: setEditingGroup
          }}
        >
          <BotsRevealProvider value={reveal}>
            {!collapsed && showTabs ? (
              <BotSidebarTabsBar controller={tabsController} allCount={arrangedEntries.length} />
            ) : null}
            <BotSidebarEntriesList
              listRef={listRef}
              EagerEntry={EagerEntry}
              recoveryEnabled={recoveryEnabled}
              focusRequest={focusRequest}
              windowScoped={windowScoped}
              tabScoped={tabScoped}
              collapsed={collapsed}
              showTabs={showTabs}
              hasRequests={hasRequests}
              knownNoBot={knownNoBot}
              asleepIds={asleepIds}
              poppedOutEntryKeys={poppedOutEntryKeys}
              savedEntriesCount={savedEntries.length}
              arrangedEntriesCount={arrangedEntries.length}
              entries={entries}
              bots={bots}
              allBots={allBots}
              unresolvedClaims={unresolvedClaims}
              draggable={draggable}
              windowDrag={windowDrag}
              searchOpen={searchOpen}
              drag={drag}
              tabsController={tabsController}
              pendingRenameKey={pendingRenameKey}
              revealId={revealId}
              previewEntryKey={keyboardPreview?.botEntryKey}
              activeGroupId={activeGroupId}
              singleBotExpanded={onlyBot}
              selectionForEntry={selectionForEntry}
              isActiveHome={isActiveHome}
              onOpenBot={onOpenBot}
              onOpenNewBot={openNewBot}
              onManageGroupMembers={setEditingGroup}
              onDeleteGroup={(group) => void deleteGroup(group)}
              onClearPendingRename={(entryId) =>
                setPendingRenameKey((c) => (c === entryId ? null : c))
              }
              onShortcutWorkersChange={onShortcutWorkersChange}
            />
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
        {showTabs ? <BotSidebarTabDialogs controller={tabsController} /> : null}
      </div>
    </BotSidebarTabActionsProvider>
  )
}
