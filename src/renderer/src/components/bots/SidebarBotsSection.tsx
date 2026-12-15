import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { BotSidebarTreeEntry } from './BotSidebarTreeEntry'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'
import { useBotSidebarEntries } from './use-bot-sidebar-entries'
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
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import { BotFolderDialogs, type BotFolderDialogState } from './BotFolderDialogs'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-folds'
import { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import { getBotSidebarFolderGroupKey } from '../../../../shared/bots/bot-sidebar-folders'
import { unfoldBotSidebarEntry } from './unfold-bot-sidebar-folders'
import { BotGroupLinkRemoveDialog } from './BotGroupLinkRemoveDialog'
import { useBotSidebarDragging } from './use-bot-sidebar-interactions'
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
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const activeWorkspaceId = useAppStore((s) =>
    s.activeView === 'tasks' ||
    s.activeView === 'activity' ||
    selectActiveBotGroupRoomId(s) !== null
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const activeBotMatchWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const { windowClaims, allBots, bots, groups, primaryBotId, primaryHostId, offlineStripDown } =
    useBotWindowScopedLists(windowScoped, scopedClaims)
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const activeRoomId = useAppStore(selectActiveBotGroupRoomId)
  const activeGroup = activeRoomId ? findBotGroupRoom(groups, activeRoomId)?.group : undefined
  const activeGroupId = activeGroup ? botSidebarEntryKey(activeGroup) : null
  const deleteGroup = useBotGroupDelete()
  const [newBotOpen, setNewBotOpen] = useState(false)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const openNewBot = (): void => {
    setNewMenuOpen(false)
    setNewBotOpen(true)
  }
  const [importOpen, setImportOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<
    BotGroup | { creating: true; initialMembers?: readonly Bot[] } | null
  >(null)
  const [removingLink, setRemovingLink] = useState<{ group: BotGroup; bot: Bot } | null>(null)
  const [folderDialog, setFolderDialog] = useState<BotFolderDialogState | null>(null)
  const [pendingRenameKey, setPendingRenameKey] = useState<string | null>(null)
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = useMemo(
    () => (windowScoped ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries) : []),
    [windowScoped, windowClaims, bots, savedEntries]
  )
  const { entries, facts } = useBotSidebarEntries(
    savedEntries,
    activeWorkspaceId,
    activeBotMatchWorkspaceId,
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
    () => new Map(groups.map((group) => [botSidebarEntryKey(group), group])),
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
  const showSectionBar = !tabScoped
  const showSearch = !tabScoped && (windowScoped ? savedEntries.length >= 2 : hasEntries)
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot, enabled: showSearch })
  const { open: searchOpen, endForReveal } = search
  const { selectedEntryKeys, selectionForEntry } = useBotSidebarSelection({
    entries: visibleEntries,
    activeWorkspaceId: activeBotMatchWorkspaceId,
    activeGroupId,
    getListScope,
    searchOpen
  })
  const manualOrder = useAppStoreKey('botSidebarView', (s) => s.sortBy === 'manual')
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
      onRemoveLink: (group, bot) => setRemovingLink({ group, bot })
    })
  const knownNoBot = useKnownNoBot(!windowScoped && !hasEntries)
  const collapsed = showSectionBar && savedCollapsed && !searchOpen
  const onShortcutWorkersChange = useBotWindowShortcutTargetsSync(windowScoped, entries, collapsed)
  // The + menu unmounts with the folded header's controls; a fold it didn't see must not reopen it on unfold.
  if (collapsed && newMenuOpen) {
    setNewMenuOpen(false)
  }
  const collapseAll = useBotCollapseAll(entries, savedEntries)
  const preview = summarizeBotPreview(facts)
  const listShown = !collapsed && treeRows.length > 0
  const singleBotExpanded =
    windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, endForReveal, windowScoped)
  useBotsKeyboardCyclePublication({ entries: visibleEntries, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = useBotsActiveHome(
    activeBotMatchWorkspaceId,
    visibleEntries
  )
  const handleRenameEntry = useCallback(
    (entryKey: string) => {
      endForReveal()
      setPendingRenameKey(entryKey)
      unfoldBotSidebarEntry(entryKey, undefined, !windowScoped)
    },
    [endForReveal, windowScoped]
  )
  const handleNewFolder = useCallback((entryKeys: readonly string[]) => {
    setFolderDialog({ type: 'moveEntriesToNewFolder', entryKeys })
  }, [])
  if (pendingRenameKey !== null && !entries.some((entry) => entry.id === pendingRenameKey)) {
    setPendingRenameKey(null)
  }
  useLayoutEffect(() => {
    if (pendingRenameKey && !collapsed && listRef.current) {
      botSidebarVirtualScrollers.get(listRef.current)?.(pendingRenameKey)
    }
  }, [pendingRenameKey, collapsed])
  const toggleBots = (): void => {
    if (!search.endForFold()) {
      appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
    }
  }
  const collapseLabel = collapsed
    ? t('bots.section.expand', 'Expand Bots')
    : t('bots.section.collapse', 'Collapse Bots')
  return (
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
            {collapsed || windowScoped ? null : <SharedBotRequestRows />}
            {!collapsed && hasEntries && treeRows.length === 0 ? (
              <div className="px-4 text-xs text-muted-foreground">
                {t('bots.options.noneMatch', 'No bots match these filters.')}
              </div>
            ) : null}
            {!collapsed &&
            treeRows.length === 0 &&
            unresolvedClaims.length === 0 &&
            !hasRequests &&
            knownNoBot ? (
              <SidebarBotsEmptyState onNewBot={openNewBot} />
            ) : null}
            {listShown ? (
              <BotSidebarVirtualRows
                entries={treeRows}
                draggingId={entryDrag.state.draggingGroupId ?? folderDrag.state.draggingGroupId}
                revealId={pendingRenameKey ?? reveal.request?.target.entryKey}
                sectionEndIndices={sectionEndIndices}
                previewId={keyboardPreview?.botEntryKey}
                renderEntry={(row, index, sectionBottom) => (
                  <BotSidebarTreeEntry
                    row={row}
                    drag={entryDragProps(row, manualOrder ? sectionBottom : undefined)}
                    onOpen={onOpenBot}
                    onFolderAction={setFolderDialog}
                    onToggleFolder={(id) => toggleCollapsedGroup(getBotSidebarFolderGroupKey(id))}
                    onToggleGroup={(id) => toggleCollapsedGroup(getBotSidebarGroupFoldKey(id))}
                    onManageMembers={setEditingGroup}
                    onRemoveLink={(group, bot) => setRemovingLink({ group, bot })}
                    onDeleteGroup={(group) => void deleteGroup(group)}
                    groupsByKey={groupsByKey}
                    membersByGroup={membersByGroup}
                    activeGroupId={keyboardPreview ? null : activeGroupId}
                    isActiveHome={isActiveHome}
                    pendingRenameKey={pendingRenameKey}
                    onRenameConsumed={(id) =>
                      setPendingRenameKey((current) => (current === id ? null : current))
                    }
                    folderSummaries={folderSummaries}
                    selection={row.kind === 'entry' ? selectionForEntry(row.entry) : undefined}
                    onNewFolder={windowScoped ? undefined : handleNewFolder}
                    alwaysExpanded={singleBotExpanded}
                    ignoreSleepingWorkers={tabScoped}
                    onShortcutWorkersChange={onShortcutWorkersChange}
                    folderDrag={folderDragProps(row, index, sectionBottom)}
                    dropTarget={
                      entryDrag.state.dropTargetId === row.id ||
                      folderDrag.state.dropTargetId === row.id
                    }
                    bodyLocationByBotKey={bodyLocationByBotKey}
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
      {folderDialog ? (
        <BotFolderDialogs state={folderDialog} onClose={() => setFolderDialog(null)} />
      ) : null}
      {removingLink ? (
        <BotGroupLinkRemoveDialog
          open
          group={removingLink.group}
          bot={removingLink.bot}
          onOpenChange={(open) => {
            if (!open) {
              setRemovingLink(null)
            }
          }}
        />
      ) : null}
      {editingGroup ? (
        <LazyBotGroupMembersDialog
          group={'creating' in editingGroup ? undefined : editingGroup}
          initialMembers={'creating' in editingGroup ? editingGroup.initialMembers : undefined}
          availableBots={windowScoped && 'creating' in editingGroup ? bots : undefined}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
    </div>
  )
}
