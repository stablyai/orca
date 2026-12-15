import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { squadIdForEntryKey } from '../../../../shared/bots/bot-squads'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { BotSidebarDragFrame, BotSidebarEntry } from './BotSidebarEntry'
import { BotGroupRow } from './BotGroupRow'
import { BotSquadRow } from './BotSquadRow'
import type { BotSquadDialogMode } from './BotSquadDialog'
import { useBotSquadActions } from './use-bot-squad-actions'
import { useBotSidebarDrag } from './use-bot-sidebar-drag'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarSectionHeader } from './BotSidebarSectionHeader'
import { useBotSidebarRows } from './use-bot-sidebar-rows'
import {
  LazyBotGroupMembersDialog,
  LazyBotSquadDialog,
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
import { useBotSidebarSelection } from './use-bot-sidebar-selection'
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
  const [editingSquad, setEditingSquad] = useState<BotSquadDialogMode | null>(null)
  const [pendingRenameKey, setPendingRenameKey] = useState<string | null>(null)
  const toggleBotSquadFold = appStoreActions.toggleBotSquadFold
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const unresolvedClaims = useMemo(
    () => (windowScoped ? collectUnresolvedBotWindowClaims(windowClaims, bots, savedEntries) : []),
    [windowScoped, windowClaims, bots, savedEntries]
  )
  const { entries, displayRows, facts } = useBotSidebarRows({
    savedEntries,
    windowScoped,
    tabScoped,
    activeWorkspaceId,
    activeBotMatchWorkspaceId
  })
  const listRef = useRef<HTMLDivElement>(null)
  const hasSquads = useAppStoreKey('botSquads', (squads) => squads.length > 0)
  const hasEntries = savedEntries.length > 0 || (!windowScoped && hasSquads)
  const showSectionBar = !tabScoped
  const showSearch = tabScoped ? false : windowScoped ? savedEntries.length >= 2 : hasEntries
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot, enabled: showSearch })
  const { open: searchOpen, endForReveal } = search
  const windowDrag = !searchOpen && Boolean(window.api?.ownership?.dropTarget)
  // Only the saved order can be dragged, as for workspaces.
  const draggable = useAppStoreKey('botSidebarView', (s) => s.sortBy === 'manual') && !searchOpen
  // The first-bot card (whose Skip turns bots off) waits until every host has answered this session
  // with no bot: a list loading or kept from before, a failed read or a homeless bot never offers it.
  const knownNoBot = useKnownNoBot(!windowScoped && !hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = showSectionBar ? savedCollapsed && !searchOpen : false
  const onShortcutWorkersChange = useBotWindowShortcutTargetsSync(windowScoped, entries, collapsed)
  // The + menu unmounts with the folded header's controls; a fold it didn't see must not reopen it on unfold.
  if (collapsed && newMenuOpen) {
    setNewMenuOpen(false)
  }
  const collapseAll = useBotCollapseAll(entries, savedEntries)
  const selectionForEntry = useBotSidebarSelection({
    entries: useMemo(() => displayRows.filter((entry) => entry.kind !== 'squad'), [displayRows]),
    activeWorkspaceId: activeBotMatchWorkspaceId,
    activeGroupId
  })
  const preview = summarizeBotPreview(facts)
  const { drag, dragForEntry } = useBotSidebarDrag(displayRows, listRef, draggable)
  const { openOrCreateSquadChat, removeSquad } = useBotSquadActions({ onOpenBot })
  const listShown = !collapsed && displayRows.length > 0
  const singleBotExpanded =
    windowScoped && savedEntries.length === 1 && unresolvedClaims.length === 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, search.endForReveal)
  // Previous/Next workspace reaches the bot rows on screen, and a held key previews them as in Projects.
  useBotsKeyboardCyclePublication({ entries: displayRows, listRef, listShown, onOpenBot })
  const { keyboardPreview, isActiveHome } = useBotsActiveHome(activeBotMatchWorkspaceId, entries)
  const handleRenameEntry = useCallback(
    (entryKey: string) => {
      endForReveal()
      setPendingRenameKey(entryKey)
      const store = useAppStore.getState()
      if (store.collapsedGroups.has(BOTS_GROUP_KEY)) {
        appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
      }
      const containingSquadId = squadIdForEntryKey(store.botSquads, entryKey)
      if (containingSquadId && store.botSquadFolds[containingSquadId] === 'folded') {
        store.setBotSquadFold(containingSquadId, 'open')
      }
    },
    [endForReveal]
  )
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
          onNewSquad={windowScoped ? undefined : () => setEditingSquad({ kind: 'create' })}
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
              (displayRows.length > 0 || hasRequests || unresolvedClaims.length > 0) && 'pb-1 px-1',
              collapsed && 'hidden'
            )}
          >
            {/* Shares offered to this account sit first, where each agent will join the list. */}
            {collapsed || windowScoped ? null : <SharedBotRequestRows />}
            {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
            {collapsed ? null : savedEntries.length > 0 && displayRows.length === 0 ? (
              <div className="px-4 text-xs text-muted-foreground">
                {t('bots.options.noneMatch', 'No bots match these filters.')}
              </div>
            ) : displayRows.length === 0 && unresolvedClaims.length === 0 ? (
              hasRequests || windowScoped || !knownNoBot ? null : (
                <SidebarBotsEmptyState onNewBot={openNewBot} />
              )
            ) : (
              <>
                {displayRows.length > 0 ? (
                  <BotSidebarVirtualRows
                    entries={displayRows}
                    draggingId={drag.state.draggingGroupId}
                    revealId={pendingRenameKey ?? reveal.request?.target.entryKey}
                    previewId={keyboardPreview?.botEntryKey}
                    renderEntry={(entry) => {
                      const entryDrag =
                        draggable || (windowDrag && entry.kind === 'bot')
                          ? dragForEntry(entry.id)
                          : undefined
                      if (entry.kind === 'squad') {
                        const squadMembers = entry.members.map((member) => member.bot)
                        const squadGroup = entry.linkedGroup?.group ?? null
                        return (
                          <BotSidebarDragFrame id={entry.id} drag={entryDrag}>
                            <BotSquadRow
                              squad={entry.squad}
                              folded={entry.folded}
                              members={squadMembers}
                              linkedGroup={squadGroup}
                              summary={entry.summary}
                              dragHandle={entryDrag !== undefined}
                              onToggleFold={() => toggleBotSquadFold(entry.squad.id)}
                              onOpenSquadChat={() =>
                                void openOrCreateSquadChat(entry.squad, squadGroup, bots)
                              }
                              onManageMembers={() =>
                                setEditingSquad({ kind: 'edit', squad: entry.squad })
                              }
                              onRename={() =>
                                setEditingSquad({
                                  kind: 'edit',
                                  squad: entry.squad,
                                  focusName: true
                                })
                              }
                              onDelete={() => removeSquad(entry.squad)}
                            />
                          </BotSidebarDragFrame>
                        )
                      }
                      const entrySelection = selectionForEntry(entry)
                      const rename = {
                        beginRename: pendingRenameKey === entry.id,
                        onBeginRenameConsumed: () =>
                          setPendingRenameKey((c) => (c === entry.id ? null : c))
                      }
                      return entry.kind === 'group' ? (
                        <BotSidebarDragFrame
                          id={entry.id}
                          drag={entryDrag}
                          indented={entry.depth === 1}
                        >
                          <BotGroupRow
                            group={entry.group}
                            home={entry.home}
                            members={botGroupMemberBots(entry.group, tabScoped ? allBots : bots)}
                            isActive={!keyboardPreview && activeGroupId === entry.group.id}
                            onOpen={onOpenBot}
                            onManageMembers={() => setEditingGroup(entry.group)}
                            onDelete={() => void deleteGroup(entry.group)}
                            dragHandle={entryDrag !== undefined}
                            {...rename}
                            selection={entrySelection}
                          />
                        </BotSidebarDragFrame>
                      ) : (
                        <BotSidebarEntry
                          bot={entry.bot}
                          home={entry.home}
                          isActive={isActiveHome(entry.bot, entry.home.id)}
                          onOpen={onOpenBot}
                          drag={entryDrag}
                          indented={entry.depth === 1}
                          onCreateSquadWithBot={
                            windowScoped
                              ? undefined
                              : (botKey) =>
                                  setEditingSquad({ kind: 'create', initialBotKey: botKey })
                          }
                          alwaysExpanded={singleBotExpanded}
                          ignoreSleepingWorkers={tabScoped}
                          onShortcutWorkersChange={onShortcutWorkersChange}
                          {...rename}
                          selection={entrySelection}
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
                {drag.state.draggingGroupId !== null && drag.state.dropIndicatorY !== null ? (
                  <WorktreeSidebarDropIndicator y={drag.state.dropIndicatorY} />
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
      {editingSquad ? (
        <LazyBotSquadDialog
          mode={editingSquad}
          bots={bots}
          groups={groups}
          onClose={() => setEditingSquad(null)}
        />
      ) : null}
    </div>
  )
}
