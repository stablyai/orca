import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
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
import { watchPendingSidebarRename } from '@/components/sidebar/worktree-list/navigation/use-pending-reveal'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import * as entryKeys from './bot-sidebar-entry-keys'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotGroupRow } from './BotGroupRow'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'

import { LazyBotGroupMembersDialog, LazyBotCreationDialog } from './lazy-bot-dialogs'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import * as preview from '../../../../shared/bots/bot-collapsed-preview'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import * as pending from '../sidebar/worktree-list/navigation/pending-reveal-inputs'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import { BotsRevealProvider, type BotsRevealRequest } from './bots-sidebar-reveal-context'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { PairedServerBotsList, usePairedServerBots } from './PairedServerBotsList'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import { useBotSidebarSelection } from './use-bot-sidebar-selection'
import { BotWindowOfflineStrip, BotWindowUnresolvedBotRow } from './BotWindowOfflineRows'
import * as windowScope from './bot-window-scope'
import { appStoreActions } from '@/store/actions'
import * as cycle from './bots-keyboard-cycle-publication'

const BotEntry = lazyWithPreload(
  () => import('./BotSidebarEntry').then((module) => ({ default: module.BotSidebarEntry })),
  { reloadKey: 'bot-sidebar-entry' }
)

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
  Entry?: React.ComponentType<React.ComponentProps<typeof BotEntry>>
}): React.JSX.Element {
  const t = useTranslate()
  const hasRequests = useSharedBotRequests(!windowScoped).length > 0 && !windowScoped
  const paired = usePairedServerBots()
  const savedCollapsed = useAppStoreKey('collapsedGroups', (s) => s.has(group.BOTS_GROUP_KEY))
  const activeRoomId = useAppStore(selectActiveBotGroupRoomId)
  const cycleOrigin = useAppStoreFields(cycleOriginFields, selectSidebarCycleOrigin)
  const activeWorkspaceId = activeRoomId === null ? cycleOrigin : null
  const botWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const { windowClaims, allBots, bots, groups, primaryBotId, primaryHostId, offlineStripDown } =
    windowScope.useBotWindowScopedLists(windowScoped, scopedClaims)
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
    () => entryKeys.getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = windowScoped
    ? windowScope.collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries)
    : []
  // Compute home & worker statuses once and share across sorting and folded preview.
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = entryKeys.poppedOutBotEntryKeys(savedEntries, ownershipIndex)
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
  const sortSignals = new Map(
    savedFacts.map((f) => [entryKeys.botSidebarEntryKey(f.bot), f.sortSignal])
  )
  // Hide sleeping bots keeps the open bot and any popped-out bot (it is open in another window, §4.1).
  const asleepIds = new Set<string>()
  for (const fact of savedFacts) {
    const key = entryKeys.botSidebarEntryKey(fact.bot)
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const active =
      botWorkspaceId === folderWorkspaceKey(fact.home.id) ||
      homeWorkersByHostIdentity.get(home)?.workers.some((w) => w.id === activeWorkspaceId)
    if (preview.botPreviewSignal(fact) === null && !poppedOutEntryKeys.has(key) && !active) {
      asleepIds.add(key)
    }
  }
  const entries = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  const selectionForEntry = useBotSidebarSelection({
    entries,
    activeWorkspaceId: botWorkspaceId,
    activeGroupId
  })
  const listRef = useRef<HTMLDivElement>(null)
  const hasEntries = savedEntries.length > 0
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot, enabled: showSearch })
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
  const onShortcutWorkersChange = windowScope.useBotWindowShortcutTargetsSync(
    windowScoped,
    entries,
    collapsed
  )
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
  const factById = new Map(savedFacts.map((fact) => [entryKeys.botSidebarEntryKey(fact.bot), fact]))
  const facts = entries.flatMap((entry) => factById.get(entry.id) ?? [])
  // Bots reorder through the project-group header drag: one root bucket, each bot's order saved on its host.
  const drag = useBotSidebarReorder(entries, listRef, draggable)

  const listShown = !collapsed && entries.length > 0
  const onlyBot = windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, homeWorkers, () => {
    endForReveal()
    setPendingRenameKey(null)
  })
  const revealId = pendingRenameKey ?? focusRequest?.entryId ?? reveal.request?.target.entryKey
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  cycle.useBotsKeyboardCyclePublication({ entries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = cycle.useBotsActiveHome(botWorkspaceId, entries)
  const handleRenameEntry = (entryKey: string) => {
    cancelWorkerRename(reveal.request)
    endForReveal()
    setPendingRenameKey(entryKey)
    if (useAppStore.getState().collapsedGroups.has(group.BOTS_GROUP_KEY)) {
      appStoreActions.toggleCollapsedGroup(group.BOTS_GROUP_KEY)
    }
  }
  // The focus watcher catches a newly opened search. An existing empty field leaves the row visible.
  const busy = Boolean(search.showingResults || newMenuOpen || creation || editingGroup)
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

  const pad = entries.length > 0 || hasRequests || unresolvedClaims.length > 0 || paired.length > 0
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
          preview={preview.summarizeBotPreview(facts)}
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
            className={cn(
              'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
              windowScoped && 'flex-1',
              pad && 'pb-1 px-1',
              collapsed && 'hidden'
            )}
          >
            {/* Shares offered to this account sit first, where each agent will join the list. */}
            {collapsed || windowScoped ? null : <SharedBotRequestRows />}
            {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
            {collapsed ? null : savedEntries.length > 0 && entries.length === 0 ? (
              <div className="px-4 text-xs text-muted-foreground">
                {t('bots.options.noneMatch', 'No bots match these filters.')}
              </div>
            ) : entries.length === 0 && unresolvedClaims.length === 0 ? (
              hasRequests || windowScoped || !knownNoBot || paired.length > 0 ? null : (
                <SidebarBotsEmptyState onNewBot={openNewBot} />
              )
            ) : (
              <>
                {entries.length > 0 ? (
                  <BotSidebarVirtualRows
                    getPendingEntry={recoveryEnabled ? BotEntry.WithFallback.getPending : undefined}
                    entries={entries}
                    draggingId={drag.state.draggingGroupId}
                    revealId={revealId}
                    previewId={keyboardPreview?.botEntryKey}
                    renderEntry={(entry, index, fallback, previewRef) => {
                      const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
                      const entryDrag: BotSidebarEntryDrag | undefined =
                        draggable || (windowDrag && entry.kind === 'bot')
                          ? {
                              index,
                              dragging: drag.state.draggingGroupId === entry.id,
                              settling: drag.state.draggingGroupId !== null,
                              offset: drag.offsets?.get(entry.id) ?? 0,
                              onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                            }
                          : undefined
                      const rename = {
                        beginRename: pendingRenameKey === entry.id,
                        onBeginRenameConsumed: () =>
                          setPendingRenameKey((c) => (c === entry.id ? null : c))
                      }
                      if (entry.kind === 'group') {
                        return (
                          <BotSidebarDragFrame id={entry.id} drag={entryDrag} rowRef={rowRef}>
                            <BotGroupRow
                              group={entry.group}
                              home={entry.home}
                              members={botGroupMemberBots(entry.group, tabScoped ? allBots : bots)}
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
                        return <EagerEntry {...props} />
                      }
                      if (!recoveryEnabled && !BotEntry.isLoaded()) {
                        return fallback
                      }
                      const loading = { fallback, recoveryEnabled }
                      return <BotEntry.WithFallback {...loading} {...props} />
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
                {drag.state.draggingGroupId !== null && drag.state.dropIndicatorY !== null ? (
                  <WorktreeSidebarDropIndicator y={drag.state.dropIndicatorY} />
                ) : null}
              </>
            )}
            {collapsed || searchOpen ? null : <PairedServerBotsList servers={paired} />}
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
  )
}
