import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { SEAM_FRONT_TAB_FIELDS } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { BotSidebarEntry } from './BotSidebarEntry'
import { BotSidebarGroupBlock } from './BotSidebarGroupBlock'
import { summarizeBotGroupMembers } from '../../../../shared/bots/bot-sidebar-group-rows'
import { useBotSidebarRows } from './use-bot-sidebar-rows'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'

import {
  LazyBotGroupMembersDialog,
  LazyImportBotDialog,
  LazyNewBotDialog
} from './lazy-bot-dialogs'
import { summarizeBotPreview } from '../../../../shared/bots/bot-collapsed-preview'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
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
import {
  useBotsActiveHome,
  useBotsKeyboardCyclePublication
} from './bots-keyboard-cycle-publication'

/** Lists bots from this computer and paired servers in the sidebar. */
export function SidebarBotsSection({
  onOpenBot,
  reorderable = false,
  windowScoped = false,
  tabScoped = false,
  scopedClaims
}: {
  onOpenBot: () => void
  reorderable?: boolean
  /** True inside a popped-out bot or bot-tab window: scopes rows, search, options, and + to this window. */
  windowScoped?: boolean
  /** True inside a popped-out bot chat tab window: omits the Bots section header and ignores inherited filters. */
  tabScoped?: boolean
  /** Explicit bot claims for a bot-tab window whose primary window claim is a group claim. */
  scopedClaims?: readonly BotWindowClaim[]
}): React.JSX.Element {
  const t = useTranslate()
  const hasRequests = useSharedBotRequests(!windowScoped).length > 0 && !windowScoped
  const savedCollapsed = useAppStoreKey('collapsedGroups', (s) => s.has(BOTS_GROUP_KEY))
  const { activeRoomId, activeWorkspaceId } = useAppStoreFields(
    SEAM_FRONT_TAB_FIELDS,
    useShallow((s) => {
      const activeRoomId = selectActiveBotGroupRoomId(s)
      const activeWorkspaceId =
        s.activeView === 'tasks' || s.activeView === 'activity' || activeRoomId !== null
          ? null
          : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
      return { activeRoomId, activeWorkspaceId }
    })
  )
  const activeBotMatchWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const { windowClaims, allBots, bots, groups, primaryBotId, primaryHostId, offlineStripDown } =
    useBotWindowScopedLists(windowScoped, scopedClaims)
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const activeGroupId = activeRoomId ? findBotGroupRoom(groups, activeRoomId)?.group.id : null
  const deleteGroup = useBotGroupDelete()
  const [newBotOpen, setNewBotOpen] = useState(false)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const openNewBot = (): void => {
    setNewMenuOpen(false)
    setNewBotOpen(true)
  }
  const [importOpen, setImportOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<BotGroup | 'new' | null>(null)
  const [pendingRenameKey, setPendingRenameKey] = useState<string | null>(null)
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = useMemo(
    () => (windowScoped ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries) : []),
    [windowScoped, windowClaims, bots, savedEntries]
  )
  const listRef = useRef<HTMLDivElement>(null)
  const { entries, rows, visibleEntries, facts, factsByKey, poppedOutEntryKeys, unfoldGroupFor } =
    useBotSidebarRows({
      savedEntries,
      listRef,
      activeWorkspaceId,
      activeBotMatchWorkspaceId,
      tabScoped
    })
  const selectionForEntry = useBotSidebarSelection({
    entries: visibleEntries,
    activeWorkspaceId: activeBotMatchWorkspaceId,
    activeGroupId
  })
  const hasEntries = savedEntries.length > 0
  const showSectionBar = !tabScoped
  const showSearch = tabScoped ? false : windowScoped ? savedEntries.length >= 2 : hasEntries
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({
    listRef,
    savedEntries,
    onOpenBot,
    unfoldGroupFor,
    enabled: showSearch
  })
  const { open: searchOpen, endForReveal } = search
  const windowDrag = !searchOpen && Boolean(window.api?.ownership?.dropTarget)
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
  const collapsed = showSectionBar ? savedCollapsed && !searchOpen : false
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
  const preview = summarizeBotPreview(facts)
  const drag = useBotSidebarReorder({
    rows,
    visibleEntries,
    listRef,
    canReorder,
    windowDrag,
    poppedOutEntryKeys
  })
  const listShown = !collapsed && entries.length > 0
  const singleBotExpanded =
    windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, (entryKey) => {
    endForReveal()
    unfoldGroupFor(entryKey)
  })
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  useBotsKeyboardCyclePublication({ entries: visibleEntries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = useBotsActiveHome(
    activeBotMatchWorkspaceId,
    visibleEntries
  )
  const handleRenameEntry = useCallback(
    (entryKey: string) => {
      endForReveal()
      unfoldGroupFor(entryKey)
      setPendingRenameKey(entryKey)
      if (useAppStore.getState().collapsedGroups.has(BOTS_GROUP_KEY)) {
        appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
      }
    },
    [endForReveal, unfoldGroupFor]
  )
  if (pendingRenameKey !== null && !entries.some((entry) => entry.id === pendingRenameKey)) {
    setPendingRenameKey(null)
  }
  useLayoutEffect(() => {
    if (pendingRenameKey && !collapsed && listRef.current) {
      botSidebarVirtualScrollers.get(listRef.current)?.(pendingRenameKey)
    }
  }, [pendingRenameKey, collapsed])
  const renameFor = (entryKey: string) => ({
    beginRename: pendingRenameKey === entryKey,
    onBeginRenameConsumed: () => setPendingRenameKey((key) => (key === entryKey ? null : key))
  })
  const renderBot = (
    entry: Extract<BotSidebarSelectionEntry, { kind: 'bot' }>,
    memberIndex?: number
  ) => (
    <BotSidebarEntry
      key={entry.id}
      bot={entry.bot}
      home={entry.home}
      isActive={isActiveHome(entry.bot, entry.home.id)}
      onOpen={onOpenBot}
      drag={drag.dragFor(entry, memberIndex)}
      alwaysExpanded={singleBotExpanded}
      ignoreSleepingWorkers={tabScoped}
      onShortcutWorkersChange={onShortcutWorkersChange}
      {...renameFor(entry.id)}
      selection={selectionForEntry(entry)}
    />
  )
  const toggleBots = (): void => {
    if (!search.endForFold()) {
      appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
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
        windowScoped && 'flex-1',
        !showSectionBar && 'pt-1',
        searchOpen && 'grow'
      )}
    >
      {/* Each folded face is a button of its own above the shared fold button. */}
      {showSectionBar ? (
        <BotSidebarSectionHeader
          windowScoped={windowScoped}
          reorderable={reorderable}
          collapsed={collapsed}
          collapseLabel={collapseLabel}
          preview={preview}
          toggleBots={toggleBots}
          collapseAll={collapseAll}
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
          onImport={() => setImportOpen(true)}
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
            {savedEntries.length > 0 && entries.length === 0 ? (
              collapsed ? null : (
                <div className="px-4 text-xs text-muted-foreground">
                  {t('bots.options.noneMatch', 'No bots match these filters.')}
                </div>
              )
            ) : entries.length === 0 && unresolvedClaims.length === 0 ? (
              collapsed || hasRequests || windowScoped || !knownNoBot ? null : (
                <SidebarBotsEmptyState onNewBot={openNewBot} />
              )
            ) : collapsed ? null : (
              <>
                {entries.length > 0 ? (
                  <BotSidebarVirtualRows
                    entries={rows}
                    draggingId={drag.draggingId}
                    revealId={pendingRenameKey ?? reveal.request?.target.entryKey}
                    previewId={keyboardPreview?.botEntryKey}
                    nestedIds={openMemberIds}
                    renderEntry={(row) =>
                      row.kind === 'group' ? (
                        <BotSidebarGroupBlock
                          row={row}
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
                      ) : (
                        renderBot(row)
                      )
                    }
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
      {newBotOpen ? (
        <LazyNewBotDialog
          open={newBotOpen}
          onOpenChange={setNewBotOpen}
          onCreated={onOpenBot}
          onImport={() => setImportOpen(true)}
        />
      ) : null}
      {importOpen ? (
        <LazyImportBotDialog open={importOpen} onOpenChange={setImportOpen} onCreated={onOpenBot} />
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
