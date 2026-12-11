import React, { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { FolderPlus } from 'lucide-react'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { useProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/project-group-header-drag'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotPreviewFacts } from '../../../../shared/bots/bot-collapsed-preview'
import {
  botGroupMemberBots,
  type BotSidebarEntry as Entry
} from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame, BotSidebarEntry, type BotSidebarEntryDrag } from './BotSidebarEntry'
import { BotSidebarFolderRow } from './BotSidebarFolderRow'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import {
  botSidebarFolderActions,
  openBotSidebarFolderDialog,
  readBotSidebarFolders
} from './bot-sidebar-folder-store'
import {
  botSidebarFolderKey,
  buildBotSidebarFolderRows,
  mergeBotSidebarBucketOrder
} from '../../../../shared/bots/bot-sidebar-folders'
import { useBotFolderDrag } from './use-bot-folder-drag'
import { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'

type BotEntry = Entry<Bot, BotGroup, FolderWorkspace>

/** The Bots section's rows: owner-made folders (not group chats) mixed with loose bots and groups. */
export function BotSidebarListRows({
  entries,
  allEntries,
  facts,
  bots,
  listRef,
  draggable,
  searchOpen,
  activeWorkspaceId,
  activeGroupId,
  revealId,
  renameKey,
  onRenameConsumed,
  onOpenBot,
  onManageGroup,
  onDeleteGroup
}: {
  entries: readonly BotEntry[]
  /** Every row in saved order, hidden ones too: a drop saves one order across them. */
  allEntries: readonly BotEntry[]
  facts: readonly (BotPreviewFacts & { bot: Bot })[]
  bots: readonly Bot[]
  listRef: React.RefObject<HTMLDivElement | null>
  /** Manual sort with no search: rows reorder. */
  draggable: boolean
  searchOpen: boolean
  activeWorkspaceId: string | null
  activeGroupId: string | null | undefined
  revealId: string | undefined
  renameKey: string | null
  onRenameConsumed: (entryKey: string) => void
  onOpenBot: () => void
  onManageGroup: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const factsById = useMemo(
    () => new Map(facts.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [facts]
  )
  const folderRows = useBotSidebarFolderRows(entries, allEntries, factsById)
  const hasFolders = folderRows.state.folders.length > 0
  const getList = useCallback(() => listRef.current, [listRef])
  const folderMove = useBotFolderDrag({
    getList,
    onMove: botSidebarFolderActions.moveBot
  })
  const { tookDrop } = folderMove
  // Over another folder or the loose rows, a drop moves the bot there instead of reordering.
  const crossFolder = folderMove.state !== null && folderMove.state.target !== undefined
  const saveOrder = useCallback(
    (dropped: readonly string[]) => {
      let bucketIds = dropped
      const folders = readBotSidebarFolders()
      const folderKeys = new Set(folders.folders.map(({ id }) => botSidebarFolderKey(id)))
      // The top level: folders' places are this desktop's, the loose rows' go to their hosts too.
      if (bucketIds.some((id) => folderKeys.has(id))) {
        const top = buildBotSidebarFolderRows(allEntries, folders, () => true).map(({ id }) => id)
        botSidebarFolderActions.setTopOrder(mergeBotSidebarBucketOrder(top, bucketIds))
        bucketIds = bucketIds.filter((id) => !folderKeys.has(id))
      }
      const byId = new Map(allEntries.map((entry) => [entry.id, entry]))
      const merged = mergeBotSidebarBucketOrder(
        allEntries.map(({ id }) => id),
        bucketIds
      )
      merged.forEach((id, sidebarOrder) => {
        const entry = byId.get(id)!
        const owner = entry.kind === 'bot' ? entry.bot : entry.group
        // A disconnected server's rows keep their place; a first drop doesn't write to them.
        if (owner.sidebarOrder === sidebarOrder || readBotHostState(owner.hostId) !== 'live') {
          return
        }
        const saved =
          entry.kind === 'group'
            ? callBotRpc(entry.group, 'bots.groups.reorder', {
                groupId: entry.group.id,
                sidebarOrder
              })
            : updateBot(entry.bot, { sidebarOrder })
        saved.catch((error: unknown) => toast.error(botErrorMessage(error)))
      })
    },
    [allEntries]
  )
  // A drop reports every row of its list with its new index, synchronously; gather them, then save once.
  // Order matters: the folder move's pointerup listener is added first, so tookDrop() already knows
  // whether this pointerup moved the bot to another folder when the reorder's commit asks.
  const dropped = useRef<{ id: string; index: number }[]>([])
  const commitOrder = useCallback(
    (id: string, index: number) => {
      if (tookDrop()) {
        return
      }
      if (dropped.current.length === 0) {
        queueMicrotask(() => {
          const rows = dropped.current.sort((a, b) => a.index - b.index)
          dropped.current = []
          saveOrder(rows.map((row) => row.id))
        })
      }
      dropped.current.push({ id, index })
    },
    [saveOrder, tookDrop]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: folderRows.entryDrag.idsByBucket,
    projectGroupById: folderRows.entryDrag.itemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: getList
  })
  // A folder header drags in place (no floating copy: its open bots stay put) through the same top level.
  const folderDrag = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: folderRows.entryDrag.idsByBucket,
    projectGroupById: folderRows.entryDrag.itemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: getList
  })
  const offsets = drag.state.previewOffsetsById
  const reordersAt = (place: { bucket: string } | undefined): boolean =>
    draggable &&
    place !== undefined &&
    (folderRows.entryDrag.idsByBucket.get(place.bucket)?.length ?? 0) > 1
  const draggingId =
    drag.state.draggingGroupId ??
    folderDrag.state.draggingGroupId ??
    folderMove.state?.botKey ??
    null
  const dropIndicatorY = crossFolder
    ? null
    : (drag.state.dropIndicatorY ?? folderDrag.state.dropIndicatorY)

  return (
    <>
      <BotSidebarVirtualRows
        entries={folderRows.rows}
        draggingId={draggingId}
        revealId={revealId}
        renderEntry={(row, index) => {
          if (row.kind === 'folder') {
            const place = folderRows.entryDrag.placeById.get(row.id)
            const reorders = reordersAt(place)
            return (
              <BotSidebarDragFrame
                id={row.id}
                drag={
                  reorders && place
                    ? {
                        ...place,
                        // Drawn by the header itself, as it drags in place.
                        dragging: false,
                        settling: drag.state.draggingGroupId !== null,
                        offset: crossFolder ? 0 : (offsets?.get(row.id) ?? 0),
                        onPointerDown: (event) => folderDrag.onHandlePointerDown(event, row.id)
                      }
                    : undefined
                }
              >
                <BotSidebarFolderRow
                  folder={row.folder}
                  collapsed={row.collapsed}
                  summary={folderRows.summaries.get(row.folder.id)!}
                  draggable={reorders}
                  dragging={folderDrag.state.draggingGroupId === row.id}
                  dropTarget={folderMove.state?.target === row.folder.id}
                  onToggle={() => botSidebarFolderActions.toggleFolded(row.folder.id)}
                />
              </BotSidebarDragFrame>
            )
          }
          const { entry, folderId } = row
          const place = folderRows.entryDrag.placeById.get(entry.id)
          const reorders = reordersAt(place)
          // A loose row right after a folder (folded, or its last open bot) is set apart, so it doesn't read as inside.
          const previous = folderRows.rows[index - 1]
          const afterFolder =
            folderId === null &&
            (previous?.kind === 'folder' ||
              (previous?.kind === 'entry' && previous.folderId !== null))
          // Any sort can drag a bot between folders; only Manual reorders.
          const moves = hasFolders && !searchOpen && entry.kind === 'bot'
          const entryDrag: BotSidebarEntryDrag | undefined =
            (draggable || moves) && place
              ? {
                  ...place,
                  movesFolder: moves,
                  dragging:
                    drag.state.draggingGroupId === entry.id ||
                    (folderMove.state?.ownPreview === true && folderMove.state.botKey === entry.id),
                  settling: drag.state.draggingGroupId !== null,
                  // A folder's open bots slide with its header.
                  offset: crossFolder
                    ? 0
                    : (offsets?.get(entry.id) ??
                      (folderId ? offsets?.get(botSidebarFolderKey(folderId)) : undefined) ??
                      0),
                  onPointerDown: (event, options) => {
                    const reorder = reorders && options?.reorder !== false
                    if (moves) {
                      folderMove.onPointerDown(event, entry.id, folderId, !reorder)
                    }
                    if (reorder) {
                      drag.onHandlePointerDown(event, entry.id)
                    }
                  }
                }
              : undefined
          return (
            <div
              data-bot-folder-zone={folderId ?? ''}
              className={cn(
                folderId && 'pl-2',
                afterFolder && 'mt-1.5 border-t pt-1.5',
                // The line stays put while rows slide, so a drag hides it (keeping its space).
                afterFolder &&
                  (draggingId === null ? 'border-sidebar-border' : 'border-transparent')
              )}
            >
              {entry.kind === 'group' ? (
                <BotSidebarDragFrame id={entry.id} drag={entryDrag}>
                  <BotGroupRow
                    group={entry.group}
                    home={entry.home}
                    members={botGroupMemberBots(entry.group, bots)}
                    isActive={activeGroupId === entry.group.id}
                    onOpen={onOpenBot}
                    onManageMembers={() => onManageGroup(entry.group)}
                    onDelete={() => onDeleteGroup(entry.group)}
                    dragHandle={draggable}
                  />
                </BotSidebarDragFrame>
              ) : (
                <BotSidebarEntry
                  bot={entry.bot}
                  home={entry.home}
                  isActive={activeWorkspaceId === folderWorkspaceKey(entry.home.id)}
                  onOpen={onOpenBot}
                  drag={entryDrag}
                  beginRename={renameKey === entry.id}
                  onBeginRenameConsumed={() => onRenameConsumed(entry.id)}
                />
              )}
            </div>
          )
        }}
      />
      {/* With every row in a folder, a bot dragged out needs somewhere loose to land. */}
      {folderMove.state && folderMove.state.from !== null && !folderRows.hasLooseRows ? (
        <div
          data-bot-folder-zone=""
          className={cn(
            'mx-1 mt-1 flex h-8 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground',
            folderMove.state.target === null &&
              'border-worktree-sidebar-ring/60 bg-worktree-sidebar-accent text-foreground'
          )}
        >
          {t('bots.folders.dropLoose', 'Drop here for no folder')}
        </div>
      ) : null}
      {draggingId !== null && dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator y={dropIndicatorY} />
      ) : null}
    </>
  )
}

/** Right-clicking the Bots section where no row has a menu of its own offers a new folder. */
export function BotSidebarFolderContextMenu({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenu>
      {/* `contents`, so the section stays the sidebar split's own flex child. */}
      <ContextMenuTrigger className="contents">
        {/* React bubbles a dialog's right-click through its portal; only the section's own DOM opens this. */}
        <div
          className="contents"
          // A touch long-press on a row or folder opens that row's own menu, not this one too.
          onPointerDown={(event) => {
            if (
              event.pointerType !== 'mouse' &&
              event.target instanceof Element &&
              event.target.closest('[data-bot-sidebar-entry], [data-bot-folder-drop]')
            ) {
              event.stopPropagation()
            }
          }}
          onContextMenu={(event) => {
            // Text fields keep the app's own Cut/Copy/Paste menu, which a menu here would cancel.
            if (
              !(event.target instanceof Node && event.currentTarget.contains(event.target)) ||
              (event.target instanceof HTMLElement &&
                event.target.closest(
                  'input, textarea, [contenteditable]:not([contenteditable="false"])'
                ))
            ) {
              event.stopPropagation()
            }
          }}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <ContextMenuItem onSelect={() => openBotSidebarFolderDialog({ kind: 'create' })}>
          <FolderPlus className="size-3.5" />
          {t('bots.folders.newFolder', 'New folder…')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
