import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import { squadIdForEntryKey } from '../../../../shared/bots/bot-squads'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { BotSidebarDragFrame, BotSidebarEntry, type BotSidebarEntryDrag } from './BotSidebarEntry'
import { BotGroupRow } from './BotGroupRow'
import { BotSquadRow } from './BotSquadRow'
import type { BotSquadDialogMode } from './BotSquadDialog'
import { useBotSquadActions } from './use-bot-squad-actions'
import { useBotSidebarDrag } from './use-bot-sidebar-drag'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'
import { BotSidebarHeaderTools } from './BotSidebarHeaderTools'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  useBotAsleepIds,
  useBotHomeWorkers,
  useBotSidebarActivity,
  useBotSidebarArrangement
} from './use-bot-sidebar-arrangement'
import { useBotSidebarSquadRows } from './use-bot-sidebar-squad-rows'

import {
  LazyBotGroupMembersDialog,
  LazyBotSquadDialog,
  LazyImportBotDialog,
  LazyNewBotDialog
} from './lazy-bot-dialogs'
import { BotCollapsedPreview, useBotPreviewFacts } from './BotCollapsedPreview'
import { summarizeBotPreview } from '../../../../shared/bots/bot-collapsed-preview'
import { BotSidebarSearchHost } from './BotSidebarSearch'
import { useBotCollapseAll } from './use-bot-collapse-all'
import { useBotSidebarSearch } from './use-bot-sidebar-search'
import { BotsCollapseAllButton } from './BotsCollapseAllButton'
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'

/** Lists bots from this computer and paired servers in the sidebar. */
export function SidebarBotsSection({
  onOpenBot,
  reorderable = false
}: {
  onOpenBot: () => void
  reorderable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hasRequests = useSharedBotRequests().length > 0
  const bots = useBots()
  const savedCollapsed = useAppStore((s) => s.collapsedGroups.has(BOTS_GROUP_KEY))
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const activeWorkspaceId = useAppStore((s) =>
    s.activeView === 'tasks' ||
    s.activeView === 'activity' ||
    selectActiveBotGroupRoomId(s) !== null
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const groups = useBotGroups()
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
  const toggleBotSquadFold = useAppStore((s) => s.toggleBotSquadFold)
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  // Compute home & worker statuses once and share across sorting, folded preview, and Squad summaries.
  const savedHomes = useMemo(() => savedEntries.map((entry) => entry.home), [savedEntries])
  const savedHomeBots = useMemo(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' ? entry.bot : null
      })),
    [savedEntries]
  )
  const savedHomeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = useMemo(
    () =>
      new Map(
        savedHomes.map((home, index) => [
          getFolderWorkspaceHostIdentity(home),
          savedHomeWorkers[index]!
        ])
      ),
    [savedHomes, savedHomeWorkers]
  )
  const savedRows = useMemo(
    () => savedEntries.flatMap((entry) => (entry.kind === 'bot' ? [entry] : [])),
    [savedEntries]
  )
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const asleepIds = useBotAsleepIds(savedFacts, activeWorkspaceId, homeWorkersByHostIdentity)
  const sortSignals = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact.sortSignal])),
    [savedFacts]
  )
  const activityOf = useBotSidebarActivity(savedEntries, savedHomeWorkers, asleepIds, sortSignals)
  const entries = useBotSidebarArrangement(savedEntries, activityOf)
  const listRef = useRef<HTMLDivElement>(null)
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot })
  const searchOpen = search.open
  // Only the saved order can be dragged, as for workspaces.
  const draggable = useAppStore((s) => s.botSidebarView.sortBy === 'manual') && !searchOpen
  const hasEntries = useAppStore((s) => savedEntries.length > 0 || s.botSquads.length > 0)
  // The first-bot card waits until every host has answered this session with no bot.
  const knownNoBot = useKnownNoBot(!hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = savedCollapsed && !searchOpen
  // The + menu unmounts with the folded header's controls; a fold it didn't see must not reopen it on unfold.
  if (collapsed && newMenuOpen) {
    setNewMenuOpen(false)
  }
  const collapseAll = useBotCollapseAll(entries, savedEntries)
  const factsByBotKey = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [savedFacts]
  )
  const facts = useMemo(
    () => entries.flatMap((entry) => factsByBotKey.get(entry.id) ?? []),
    [factsByBotKey, entries]
  )
  const displayRows = useBotSidebarSquadRows(savedEntries, factsByBotKey, activityOf)
  const preview = summarizeBotPreview(facts)
  const { drag, dragIndexById } = useBotSidebarDrag(displayRows, listRef)
  const { openOrCreateSquadChat, removeSquad } = useBotSquadActions({ onOpenBot })
  const listShown = !collapsed && displayRows.length > 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, search.endForReveal)
  const handleRenameFromPreview = useCallback(
    (entryKey: string) => {
      setPendingRenameKey(entryKey)
      const store = useAppStore.getState()
      if (store.collapsedGroups.has(BOTS_GROUP_KEY)) {
        toggleCollapsedGroup(BOTS_GROUP_KEY)
      }
      const containingSquadId = squadIdForEntryKey(store.botSquads, entryKey)
      if (containingSquadId && store.botSquadFolds[containingSquadId] === 'folded') {
        store.setBotSquadFold(containingSquadId, 'open')
      }
    },
    [toggleCollapsedGroup]
  )
  if (pendingRenameKey !== null && !entries.some((entry) => entry.id === pendingRenameKey)) {
    setPendingRenameKey(null)
  }
  useLayoutEffect(() => {
    if (!pendingRenameKey || collapsed || !listRef.current) {
      return
    }
    botSidebarVirtualScrollers.get(listRef.current)?.(pendingRenameKey)
  }, [pendingRenameKey, collapsed])
  const toggleBots = (): void => {
    if (!search.endForFold()) {
      toggleCollapsedGroup(BOTS_GROUP_KEY)
    }
  }
  const collapseLabel = collapsed
    ? t('bots.section.expand', 'Expand Bots')
    : t('bots.section.collapse', 'Collapse Bots')

  return (
    // The sidebar's SidebarBotsSplit owns this section's height cap.
    // While searching it fills the held split, so the search area can center an empty result.
    <div className={cn('flex min-h-0 flex-col', searchOpen && 'grow')}>
      {/* Each folded face is a button of its own above the shared fold button. */}
      <SidebarSectionHeader
        title={t('bots.section.title', 'Bots')}
        sectionId="bots"
        reorderable={reorderable}
        fold={{
          collapsed,
          label: t(
            'bots.section.summary',
            '{{action}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working',
            {
              action: collapseLabel,
              total: preview.total,
              attention: preview.attention,
              unread: preview.unread,
              working: preview.working
            }
          ),
          tooltip: collapseLabel,
          onToggle: toggleBots
        }}
        titleAccessory={
          !collapsed && collapseAll && !searchOpen ? (
            <BotsCollapseAllButton collapseAll={collapseAll} />
          ) : null
        }
        summary={
          collapsed ? (
            <BotCollapsedPreview
              facts={facts}
              onOpenBot={onOpenBot}
              onRenameBot={handleRenameFromPreview}
            />
          ) : null
        }
        actions={
          collapsed ? null : (
            <>
              {hasEntries ? (
                <BotSidebarHeaderTools
                  entries={savedEntries}
                  searchOpen={searchOpen}
                  searchButtonRef={search.buttonRef}
                  onToggleSearch={search.toggleOpen}
                />
              ) : null}
              <BotSidebarNewMenu
                open={newMenuOpen}
                onOpenChange={setNewMenuOpen}
                canCreateGroup={bots.length >= 2}
                onNewBot={openNewBot}
                onImport={() => setImportOpen(true)}
                onNewSquad={() => setEditingSquad({ kind: 'create' })}
                onNewGroup={() => setEditingGroup('new')}
              />
            </>
          )
        }
      />
      <BotSidebarSearchHost
        open={searchOpen}
        regionRef={search.regionRef}
        panel={{
          entries,
          allEntries: savedEntries,
          bots,
          onSelect: search.select,
          onSupersede: search.supersede,
          onCancel: search.cancel
        }}
      >
        <BotsRevealProvider value={reveal}>
          <div
            ref={listRef}
            data-bot-sidebar-list=""
            className={cn(
              'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
              (displayRows.length > 0 || hasRequests) && 'pb-1 px-1',
              collapsed && 'hidden'
            )}
          >
            {/* Shares offered to this account sit first, where each agent will join the list. */}
            {collapsed ? null : <SharedBotRequestRows />}
            {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
            {savedEntries.length > 0 && displayRows.length === 0 ? (
              collapsed ? null : (
                <div className="px-4 text-xs text-muted-foreground">
                  {t('bots.options.noneMatch', 'No bots match these filters.')}
                </div>
              )
            ) : displayRows.length === 0 ? (
              collapsed || hasRequests || !knownNoBot ? null : (
                <SidebarBotsEmptyState onNewBot={openNewBot} />
              )
            ) : collapsed ? null : (
              <>
                <BotSidebarVirtualRows
                  entries={displayRows}
                  draggingId={drag.state.draggingGroupId}
                  revealId={pendingRenameKey ?? reveal.request?.target.entryKey}
                  renderEntry={(entry) => {
                    const dragIdx = dragIndexById.get(entry.id)
                    const entryDrag: BotSidebarEntryDrag | undefined =
                      draggable && dragIdx !== undefined
                        ? {
                            index: dragIdx,
                            dragging: drag.state.draggingGroupId === entry.id,
                            settling: drag.state.draggingGroupId !== null,
                            offset: drag.state.previewOffsetsById?.get(entry.id) ?? 0,
                            onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                          }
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
                    return entry.kind === 'group' ? (
                      <BotSidebarDragFrame
                        id={entry.id}
                        drag={entryDrag}
                        indented={entry.depth === 1}
                      >
                        <BotGroupRow
                          group={entry.group}
                          home={entry.home}
                          members={botGroupMemberBots(entry.group, bots)}
                          isActive={activeGroupId === entry.group.id}
                          onOpen={onOpenBot}
                          onManageMembers={() => setEditingGroup(entry.group)}
                          onDelete={() => void deleteGroup(entry.group)}
                          dragHandle={entryDrag !== undefined}
                        />
                      </BotSidebarDragFrame>
                    ) : (
                      <BotSidebarEntry
                        bot={entry.bot}
                        home={entry.home}
                        isActive={activeWorkspaceId === folderWorkspaceKey(entry.home.id)}
                        onOpen={onOpenBot}
                        drag={entryDrag}
                        indented={entry.depth === 1}
                        beginRename={pendingRenameKey === entry.id}
                        onBeginRenameConsumed={() =>
                          setPendingRenameKey((current) => (current === entry.id ? null : current))
                        }
                        onCreateSquadWithBot={(botKey) =>
                          setEditingSquad({ kind: 'create', initialBotKey: botKey })
                        }
                      />
                    )
                  }}
                />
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
