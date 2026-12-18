import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { SEAM_FRONT_TAB_FIELDS } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import * as group from '../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { watchPendingSidebarRename } from '@/components/sidebar/worktree-list/navigation/watch-pending-sidebar-rename'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { BotSidebarGroupBlock } from './BotSidebarGroupBlock'
import { summarizeBotGroupMembers } from '../../../../shared/bots/bot-sidebar-group-rows'
import { useBotSidebarRows } from './use-bot-sidebar-rows'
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
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import { BotsRevealProvider, type BotsRevealRequest } from './bots-sidebar-reveal-context'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { botSidebarVirtualScrollers, openMemberIds } from './bot-sidebar-virtual-scroll'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import { useBotSidebarSelection, type BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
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
  const savedCollapsed = useAppStoreKey('collapsedGroups', (s) => s.has(group.BOTS_GROUP_KEY))
  const activeRoomId = useAppStoreFields(SEAM_FRONT_TAB_FIELDS, selectActiveBotGroupRoomId)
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
  const listRef = useRef<HTMLDivElement>(null)
  const {
    entries,
    rows,
    visibleEntries,
    facts,
    factsByKey,
    homeWorkers,
    poppedOutEntryKeys,
    unfoldGroupFor
  } = useBotSidebarRows({
    savedEntries,
    listRef,
    activeWorkspaceId,
    activeBotMatchWorkspaceId: botWorkspaceId,
    tabScoped
  })
  const selectionForEntry = useBotSidebarSelection({
    entries: visibleEntries,
    activeWorkspaceId: botWorkspaceId,
    activeGroupId
  })
  const hasEntries = savedEntries.length > 0
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({
    listRef,
    savedEntries,
    onOpenBot,
    unfoldGroupFor,
    enabled: showSearch
  })
  const { open: searchOpen, endForReveal, focusRequest } = search
  const recoveryEnabled = sidebarOpen && !search.showingResults
  const windowDrag = !searchOpen && Boolean(window.api?.ownership?.dropTarget)
  // Only the saved order can be dragged, as for workspaces.
  const canReorder =
    useAppStoreKey('botSidebarView', (s) => s.sortBy === 'manual') &&
    !searchOpen &&
    !windowScoped &&
    !tabScoped
  // The first-bot card (whose Skip turns bots off) waits until every host has answered this session
  // with no bot: a list loading or kept from before, a failed read or a homeless bot never offers it.
  const knownNoBot = useKnownNoBot(!windowScoped && !hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = !tabScoped && savedCollapsed && !searchOpen
  const onShortcutWorkersChange = useBotWindowShortcutTargetsSync(
    windowScoped,
    visibleEntries,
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
  const drag = useBotSidebarReorder({
    rows,
    visibleEntries,
    listRef,
    canReorder,
    windowDrag,
    poppedOutEntryKeys
  })
  const listShown = !collapsed && entries.length > 0
  const onlyBot = windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, homeWorkers, (entryKey) => {
    endForReveal()
    unfoldGroupFor(entryKey)
    setPendingRenameKey(null)
  })
  const revealId = pendingRenameKey ?? focusRequest?.entryId ?? reveal.request?.target.entryKey
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  cycle.useBotsKeyboardCyclePublication({ entries: visibleEntries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = cycle.useBotsActiveHome(botWorkspaceId, visibleEntries)
  const handleRenameEntry = (entryKey: string) => {
    cancelWorkerRename(reveal.request)
    endForReveal()
    unfoldGroupFor(entryKey)
    setPendingRenameKey(entryKey)
    if (useAppStore.getState().collapsedGroups.has(group.BOTS_GROUP_KEY)) {
      appStoreActions.toggleCollapsedGroup(group.BOTS_GROUP_KEY)
    }
  }
  // The focus watcher catches a newly opened search. An existing empty field leaves the row visible.
  const busy = Boolean(search.showingResults || newMenuOpen || creation || editingGroup)
  const cancelRename = !sidebarOpen || collapsed || busy || !!focusRequest || !!keyboardPreview
  if (
    pendingRenameKey &&
    (cancelRename || !visibleEntries.some((e) => e.id === pendingRenameKey))
  ) {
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
  const renameFor = (entryKey: string) => ({
    beginRename: pendingRenameKey === entryKey,
    onBeginRenameConsumed: () => setPendingRenameKey((key) => (key === entryKey ? null : key))
  })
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
              (entries.length > 0 || hasRequests || unresolvedClaims.length > 0) && 'pb-1 px-1',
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
              hasRequests || windowScoped || !knownNoBot ? null : (
                <SidebarBotsEmptyState onNewBot={openNewBot} />
              )
            ) : (
              <>
                {entries.length > 0 ? (
                  <BotSidebarVirtualRows
                    getPendingEntry={recoveryEnabled ? BotEntry.WithFallback.getPending : undefined}
                    entries={rows}
                    nestedIds={openMemberIds}
                    draggingId={drag.draggingId}
                    revealId={revealId}
                    previewId={keyboardPreview?.botEntryKey}
                    renderEntry={(row, fallback, previewRefFor) => {
                      const renderBot = (
                        entry: Extract<BotSidebarSelectionEntry, { kind: 'bot' }>,
                        memberIndex?: number
                      ) => {
                        const props = {
                          bot: entry.bot,
                          home: entry.home,
                          rowRef: focusRequest?.refFor(entry.id) ?? previewRefFor(entry.id),
                          isActive: isActiveHome(entry.bot, entry.home.id),
                          onOpen: onOpenBot,
                          drag: drag.dragFor(entry, memberIndex),
                          alwaysExpanded: onlyBot,
                          ignoreSleepingWorkers: tabScoped,
                          onShortcutWorkersChange,
                          ...renameFor(entry.id),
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
                      }
                      if (row.kind === 'bot') {
                        return renderBot(row)
                      }
                      return (
                        <BotSidebarGroupBlock
                          row={row}
                          rowRef={focusRequest?.refFor(row.id)}
                          faces={botGroupMemberBots(row.group, tabScoped ? allBots : bots)}
                          signals={summarizeBotGroupMembers(
                            row.members.flatMap((member) => factsByKey.get(member.id) ?? [])
                          )}
                          isActive={!keyboardPreview && activeGroupId === row.group.id}
                          renderBot={renderBot}
                          drag={drag.dragFor(row)}
                          dropTarget={drag.targetId === row.id}
                          {...renameFor(row.id)}
                          selection={selectionForEntry(row)}
                          onOpen={onOpenBot}
                          onManageMembers={() => setEditingGroup(row.group)}
                          onDelete={() => void deleteGroup(row.group)}
                        />
                      )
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
                {drag.dropIndicatorY !== null ? (
                  <WorktreeSidebarDropIndicator y={drag.dropIndicatorY} />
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
  )
}
