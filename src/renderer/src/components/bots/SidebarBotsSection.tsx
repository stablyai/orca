import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { BotSidebarTreeEntry } from './BotSidebarTreeEntry'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotGroupDelete } from './use-bot-group-delete'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'
import { BotSidebarHeaderTools } from './BotSidebarHeaderTools'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  useBotHomeWorkers,
  useBotSidebarArrangement,
  useBotSidebarAsleepIds,
  useBotSidebarSortSignals
} from './use-bot-sidebar-arrangement'
import {
  LazyBotGroupMembersDialog,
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
import { BotFolderDialogs, type BotFolderDialogState } from './BotFolderDialogs'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-folds'
import { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import { getBotSidebarFolderGroupKey } from '../../../../shared/bots/bot-sidebar-folders'
import { unfoldBotSidebarEntry } from './unfold-bot-sidebar-folders'
import { changeSidebarGroupMembership } from './bot-sidebar-group-membership'
import { BotGroupLinkRemoveDialog } from './BotGroupLinkRemoveDialog'
import { botErrorText } from './bot-presentation'
import { useBotSidebarDragging } from './use-bot-sidebar-interactions'
import { BOT_SIDEBAR_LEAVE_GROUP_TARGET } from './bot-sidebar-drop-targets'
import { useBotSidebarSelection } from './use-bot-sidebar-selection'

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
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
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
  const removeGroupLink = async (group: BotGroup, bot: Bot): Promise<void> => {
    await changeSidebarGroupMembership(group, bot, false)
    toast.success(
      t('bots.groups.removedLinkToast', 'Removed {{name}} from “{{group}}”', {
        name: bot.name,
        group: group.name
      }),
      {
        action: {
          label: t('bots.groups.undoRemoveLink', 'Undo'),
          onClick: () => {
            void changeSidebarGroupMembership(group, bot, true).catch((error: unknown) =>
              toast.error(botErrorText(error))
            )
          }
        }
      }
    )
  }
  // Bots and groups share one list and one order; the folded header shows bots only.
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  // Compute home & worker statuses once and share across sorting and folded preview.
  const savedHomeWorkers = useBotHomeWorkers(savedEntries)
  const homeWorkersByHostIdentity = useMemo(
    () =>
      new Map(
        savedEntries.map(({ home }, index) => [
          getFolderWorkspaceHostIdentity(home),
          savedHomeWorkers[index]!
        ])
      ),
    [savedEntries, savedHomeWorkers]
  )
  const savedRows = useMemo(
    () => savedEntries.flatMap((entry) => (entry.kind === 'bot' ? [entry] : [])),
    [savedEntries]
  )
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const asleepIds = useBotSidebarAsleepIds(savedFacts, activeWorkspaceId, homeWorkersByHostIdentity)
  const sortSignals = useBotSidebarSortSignals(savedFacts)
  const entries = useBotSidebarArrangement(savedEntries, savedHomeWorkers, asleepIds, sortSignals)
  const facts = useMemo(() => {
    const factById = new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
    return entries.flatMap((entry) => factById.get(entry.id) ?? [])
  }, [savedFacts, entries])
  const rows = useBotSidebarFolderRows({ entries, groups, bots, facts })
  const { treeRows, membersByGroup, folderSummaries, bodyLocationByBotKey, groupEndIndices } = rows
  const groupsByKey = useMemo(
    () => new Map(groups.map((group) => [botSidebarEntryKey(group), group])),
    [groups]
  )
  const listRef = useRef<HTMLDivElement>(null)
  const leaveTargetRef = useRef<HTMLDivElement>(null)
  const getListScope = useCallback(() => listRef.current, [])
  // Search shows the list in place and nothing drags while it is open. Its toggle lives only in the
  // unfolded header, so a search always starts unfolded.
  const search = useBotSidebarSearch({ listRef, savedEntries, onOpenBot })
  const searchOpen = search.open
  const { selectedEntryKeys, multiselectable, handleSelectionGesture, handleSelectionContextMenu } =
    useBotSidebarSelection(treeRows, getListScope, searchOpen)
  const manualOrder = useAppStore((s) => s.botSidebarView.sortBy === 'manual')
  const { entryDrag, folderDrag, entryDragProps, folderDragProps, leaveGroup } =
    useBotSidebarDragging({
      rows,
      manualOrder,
      searchOpen,
      selectedEntryKeys,
      getListScope,
      leaveTargetRef,
      onCreateGroup: (initialMembers) => setEditingGroup({ creating: true, initialMembers }),
      onRemoveLink: (group, bot) => setRemovingLink({ group, bot })
    })
  const hasEntries = savedEntries.length > 0
  // The first-bot card (whose Skip turns bots off) waits until every host has answered this session
  // with no bot: a list loading or kept from before, a failed read or a homeless bot never offers it.
  const knownNoBot = useKnownNoBot(!hasEntries)
  // Folds even while empty, so the onboarding card can be put away. A fold landing mid-search
  // (another writer) still leaves the results showing until the search ends.
  const collapsed = savedCollapsed && !searchOpen
  // The + menu unmounts with the folded header's controls; a fold it didn't see must not reopen it on unfold.
  if (collapsed && newMenuOpen) {
    setNewMenuOpen(false)
  }
  const collapseAll = useBotCollapseAll(entries, savedEntries)
  const preview = summarizeBotPreview(facts)
  const listShown = !collapsed && treeRows.length > 0
  const reveal = useBotsSidebarReveal(listRef, listShown, savedEntries, search.endForReveal)
  const handleRenameFromPreview = useCallback((entryKey: string) => {
    setPendingRenameKey(entryKey)
    unfoldBotSidebarEntry(entryKey)
  }, [])
  const handleNewFolder = useCallback((entryKeys: readonly string[]) => {
    setFolderDialog({ type: 'moveEntriesToNewFolder', entryKeys })
  }, [])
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
          !collapsed && leaveGroup ? (
            <div
              ref={leaveTargetRef}
              data-bot-sidebar-leave-group=""
              className={cn(
                'absolute inset-0 z-10 flex items-center rounded-md border border-dashed border-sidebar-border bg-sidebar px-2 text-xs text-muted-foreground',
                entryDrag.state.dropTargetId === BOT_SIDEBAR_LEAVE_GROUP_TARGET &&
                  'border-sidebar-ring bg-sidebar-accent text-sidebar-accent-foreground'
              )}
            >
              <span className="truncate">
                {leaveGroup.enabled
                  ? t('bots.groups.dropToRemoveMember', 'Drop here to remove from {{name}}', {
                      name: leaveGroup.name
                    })
                  : t('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.')}
              </span>
            </div>
          ) : !collapsed && collapseAll && !searchOpen ? (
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
                onNewGroup={() => setEditingGroup({ creating: true })}
                onNewFolder={() => setFolderDialog({ type: 'create', parentId: null })}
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
            aria-multiselectable={multiselectable || undefined}
            className={cn(
              'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
              (treeRows.length > 0 || hasRequests) && 'pb-1 px-1',
              collapsed && 'hidden'
            )}
          >
            {/* Shares offered to this account sit first, where each agent will join the list. */}
            {collapsed ? null : <SharedBotRequestRows />}
            {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
            {collapsed ? null : savedEntries.length > 0 && treeRows.length === 0 ? (
              <div className="px-4 text-xs text-muted-foreground">
                {t('bots.options.noneMatch', 'No bots match these filters.')}
              </div>
            ) : treeRows.length === 0 ? (
              !hasRequests && knownNoBot && <SidebarBotsEmptyState onNewBot={openNewBot} />
            ) : (
              <>
                <BotSidebarVirtualRows
                  entries={treeRows}
                  draggingId={entryDrag.state.draggingGroupId ?? folderDrag.state.draggingGroupId}
                  revealId={pendingRenameKey ?? reveal.request?.target.entryKey}
                  groupEndIndices={manualOrder ? groupEndIndices : undefined}
                  renderEntry={(row, _index, sectionBottom) => (
                    <BotSidebarTreeEntry
                      row={row}
                      drag={entryDragProps(row, sectionBottom)}
                      onOpen={onOpenBot}
                      onFolderAction={setFolderDialog}
                      onToggleFolder={(id) => toggleCollapsedGroup(getBotSidebarFolderGroupKey(id))}
                      onToggleGroup={(id) => toggleCollapsedGroup(getBotSidebarGroupFoldKey(id))}
                      onManageMembers={setEditingGroup}
                      onRemoveLink={(group, bot) => setRemovingLink({ group, bot })}
                      onDeleteGroup={(group) => void deleteGroup(group)}
                      groupsByKey={groupsByKey}
                      membersByGroup={membersByGroup}
                      activeGroupId={activeGroupId}
                      activeWorkspaceId={activeWorkspaceId}
                      pendingRenameKey={pendingRenameKey}
                      onRenameConsumed={(id) =>
                        setPendingRenameKey((current) => (current === id ? null : current))
                      }
                      folderSummaries={folderSummaries}
                      selectedEntryKeys={selectedEntryKeys}
                      onSelectionGesture={handleSelectionGesture}
                      onSelectionContextMenu={handleSelectionContextMenu}
                      onNewFolder={handleNewFolder}
                      folderDrag={folderDragProps(row)}
                      dropTarget={entryDrag.state.dropTargetId === row.id}
                      bodyLocationByBotKey={bodyLocationByBotKey}
                    />
                  )}
                />
                {entryDrag.state.draggingGroupId !== null &&
                entryDrag.state.dropIndicatorY !== null ? (
                  <WorktreeSidebarDropIndicator y={entryDrag.state.dropIndicatorY} />
                ) : null}
                {folderDrag.state.draggingGroupId !== null &&
                folderDrag.state.dropIndicatorY !== null ? (
                  <WorktreeSidebarDropIndicator y={folderDrag.state.dropIndicatorY} />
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
          onConfirm={() => removeGroupLink(removingLink.group, removingLink.bot)}
        />
      ) : null}
      {editingGroup ? (
        <LazyBotGroupMembersDialog
          group={'creating' in editingGroup ? undefined : editingGroup}
          initialMembers={'creating' in editingGroup ? editingGroup.initialMembers : undefined}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
    </div>
  )
}
