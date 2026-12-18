import type { JSX, PointerEvent } from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotSidebarFolderListRow } from '../../../../shared/bots/bot-sidebar-folders'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { BotSidebarEntry } from './BotSidebarEntry'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotGroupRow } from './BotGroupRow'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import { BotSidebarFolderHeader } from './BotSidebarFolderHeader'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { BotWindowUnresolvedBotRow } from './BotWindowOfflineRows'
import type { BotWindowEntryWorkersHandler, UnresolvedBotWindowClaim } from './bot-window-scope'
import type { BotSidebarRowSelection, BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

type Entry = BotSidebarSelectionEntry

export function BotSidebarList({
  collapsed,
  windowScoped,
  tabScoped,
  savedEntryCount,
  entryCount,
  hasRequests,
  knownNoBot,
  unresolvedClaims,
  rows,
  dragIndexById,
  draggingId,
  offsets,
  dropIndicatorY,
  pinnedId,
  draggable,
  windowDrag,
  onHandlePointerDown,
  pendingRenameKey,
  setPendingRenameKey,
  renamingFolderId,
  setRenamingFolderId,
  selectionForEntry,
  onOpenBot,
  openNewBot,
  bots,
  allBots,
  activeGroupId,
  keyboardPreview,
  deleteGroup,
  setEditingGroup,
  isActiveHome,
  singleBotExpanded,
  onShortcutWorkersChange
}: {
  collapsed: boolean
  windowScoped: boolean
  tabScoped: boolean
  savedEntryCount: number
  entryCount: number
  hasRequests: boolean
  knownNoBot: boolean
  unresolvedClaims: readonly UnresolvedBotWindowClaim[]
  rows: readonly BotSidebarFolderListRow<Entry>[]
  dragIndexById: ReadonlyMap<string, number>
  draggingId: string | null
  offsets: ReadonlyMap<string, number> | undefined
  dropIndicatorY: number | null
  pinnedId: string | undefined
  draggable: boolean
  windowDrag: boolean
  onHandlePointerDown: (event: PointerEvent<HTMLElement>, id: string) => void
  pendingRenameKey: string | null
  setPendingRenameKey: (update: (current: string | null) => string | null) => void
  renamingFolderId: string | null
  setRenamingFolderId: (folderId: string | null) => void
  selectionForEntry: (entry: Entry) => BotSidebarRowSelection
  onOpenBot: () => void
  openNewBot: () => void
  bots: readonly Bot[]
  allBots: readonly Bot[]
  activeGroupId: string | null | undefined
  keyboardPreview: { botEntryKey?: string } | null
  deleteGroup: (group: BotGroup) => void
  setEditingGroup: (group: BotGroup | 'new' | null) => void
  isActiveHome: (bot: Bot, homeId: string) => boolean
  singleBotExpanded: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
}): JSX.Element {
  const t = useTranslate()
  const folderTargets = rows.some((item) => item.kind === 'folder')
  const filtersHideEveryBot = !collapsed && savedEntryCount > 0 && entryCount === 0
  return (
    <>
      {collapsed || windowScoped ? null : <SharedBotRequestRows />}
      {filtersHideEveryBot ? (
        <div className="px-4 text-xs text-muted-foreground">
          {t('bots.options.noneMatch', 'No bots match these filters.')}
        </div>
      ) : null}
      {collapsed || (filtersHideEveryBot && !folderTargets) ? null : entryCount === 0 &&
        unresolvedClaims.length === 0 &&
        !folderTargets ? (
        hasRequests || windowScoped || !knownNoBot ? null : (
          <SidebarBotsEmptyState onNewBot={openNewBot} />
        )
      ) : (
        <>
          {entryCount > 0 || folderTargets ? (
            <BotSidebarVirtualRows
              entries={rows}
              draggingId={draggingId}
              revealId={pinnedId}
              previewId={keyboardPreview?.botEntryKey}
              renderEntry={(row) => (
                <BotSidebarArrangedRow
                  row={row}
                  dragIndex={dragIndexById.get(row.id)}
                  draggingId={draggingId}
                  offsets={offsets}
                  draggable={draggable}
                  windowDrag={windowDrag}
                  onHandlePointerDown={onHandlePointerDown}
                  pendingRenameKey={pendingRenameKey}
                  setPendingRenameKey={setPendingRenameKey}
                  renamingFolderId={renamingFolderId}
                  setRenamingFolderId={setRenamingFolderId}
                  folderTargets={folderTargets}
                  selectionForEntry={selectionForEntry}
                  onOpenBot={onOpenBot}
                  bots={bots}
                  allBots={allBots}
                  tabScoped={tabScoped}
                  activeGroupId={activeGroupId}
                  keyboardPreview={keyboardPreview}
                  deleteGroup={deleteGroup}
                  setEditingGroup={setEditingGroup}
                  isActiveHome={isActiveHome}
                  singleBotExpanded={singleBotExpanded}
                  onShortcutWorkersChange={onShortcutWorkersChange}
                />
              )}
            />
          ) : null}
          {unresolvedClaims.map(({ claim, bot }) => (
            <BotWindowUnresolvedBotRow
              key={`${claim.hostId}|${claim.botId}`}
              claim={claim}
              bot={bot}
            />
          ))}
          {draggingId !== null && dropIndicatorY !== null ? (
            <WorktreeSidebarDropIndicator y={dropIndicatorY} />
          ) : null}
        </>
      )}
    </>
  )
}

function BotSidebarArrangedRow({
  row,
  dragIndex,
  draggingId,
  offsets,
  draggable,
  windowDrag,
  onHandlePointerDown,
  pendingRenameKey,
  setPendingRenameKey,
  renamingFolderId,
  setRenamingFolderId,
  folderTargets,
  selectionForEntry,
  onOpenBot,
  bots,
  allBots,
  tabScoped,
  activeGroupId,
  keyboardPreview,
  deleteGroup,
  setEditingGroup,
  isActiveHome,
  singleBotExpanded,
  onShortcutWorkersChange
}: {
  row: BotSidebarFolderListRow<Entry>
  dragIndex: number | undefined
  draggingId: string | null
  offsets: ReadonlyMap<string, number> | undefined
  draggable: boolean
  windowDrag: boolean
  onHandlePointerDown: (event: PointerEvent<HTMLElement>, id: string) => void
  pendingRenameKey: string | null
  setPendingRenameKey: (update: (current: string | null) => string | null) => void
  renamingFolderId: string | null
  setRenamingFolderId: (folderId: string | null) => void
  folderTargets: boolean
  selectionForEntry: (entry: Entry) => BotSidebarRowSelection
  onOpenBot: () => void
  bots: readonly Bot[]
  allBots: readonly Bot[]
  tabScoped: boolean
  activeGroupId: string | null | undefined
  keyboardPreview: { botEntryKey?: string } | null
  deleteGroup: (group: BotGroup) => void
  setEditingGroup: (group: BotGroup | 'new' | null) => void
  isActiveHome: (bot: Bot, homeId: string) => boolean
  singleBotExpanded: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
}): JSX.Element {
  if (row.kind === 'folder') {
    return (
      <BotSidebarFolderHeader
        folder={row.folder}
        memberCount={row.memberCount}
        renaming={renamingFolderId === row.folder.id}
        onRenamingChange={setRenamingFolderId}
      />
    )
  }
  const entry = row.entry
  const entryDrag: BotSidebarEntryDrag | undefined =
    dragIndex !== undefined && (draggable || (windowDrag && entry.kind === 'bot'))
      ? {
          index: dragIndex,
          dragging: draggingId === entry.id,
          settling: draggingId !== null,
          offset: offsets?.get(entry.id) ?? 0,
          onPointerDown: (event) => onHandlePointerDown(event, entry.id)
        }
      : undefined
  const rename = {
    beginRename: pendingRenameKey === entry.id,
    onBeginRenameConsumed: () =>
      setPendingRenameKey((current) => (current === entry.id ? null : current))
  }
  const body =
    entry.kind === 'group' ? (
      <BotSidebarDragFrame id={entry.id} drag={entryDrag}>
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
    ) : (
      <BotSidebarEntry
        bot={entry.bot}
        home={entry.home}
        isActive={isActiveHome(entry.bot, entry.home.id)}
        onOpen={onOpenBot}
        drag={entryDrag}
        alwaysExpanded={singleBotExpanded}
        ignoreSleepingWorkers={tabScoped}
        onShortcutWorkersChange={onShortcutWorkersChange}
        {...rename}
        selection={selectionForEntry(entry)}
      />
    )
  if (!folderTargets) {
    return body
  }
  return (
    <div
      data-bot-sidebar-folder-target={row.folderId ?? 'root'}
      className={row.folderId ? 'pl-3' : undefined}
    >
      {body}
    </div>
  )
}
