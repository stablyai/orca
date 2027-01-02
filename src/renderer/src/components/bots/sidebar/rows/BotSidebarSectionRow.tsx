import type React from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import { BotFolderRow } from '../../folders/BotFolderRow'
import type { useReviewFolder } from '../../sharing/use-review-folder'
import { BotHostSectionHeader } from '../hosts/BotHostSectionHeader'
import { BotSidebarDragFrame } from '../ordering/BotSidebarDragFrame'
import type * as cycle from '../ordering/bots-keyboard-cycle-publication'
import type { useBotSidebarReorder } from '../ordering/use-bot-sidebar-reorder'
import type { useBotSidebarSelection } from '../ordering/use-bot-sidebar-selection'
import type { useBotSidebarList } from '../use-bot-sidebar-list'
import type { useBotSidebarRename } from '../use-bot-sidebar-rename'
import type { useBotSidebarSearch } from '../use-bot-sidebar-search'
import { BotGroupRow } from './BotGroupRow'
import type { BotSidebarEntry } from './BotSidebarEntry'

type BotEntryComponent = React.ComponentType<React.ComponentProps<typeof BotSidebarEntry>>

type BotEntryFallbackProps = React.ComponentProps<typeof BotSidebarEntry> & {
  fallback: React.ReactNode
  recoveryEnabled: boolean
}

type BotSidebarRowItem = ReturnType<typeof useBotSidebarList>['rows'][number]

/** Renders one virtualized row in the Bots sidebar: host header, folder, group chat, or bot. */
export function BotSidebarSectionRow({
  entry,
  index,
  fallback,
  previewRef,
  list,
  allBots,
  canReorder,
  canDragFolders,
  draggingId,
  drag,
  focusRequest,
  keyboardPreview,
  activeGroupId,
  isActiveHome,
  tabScoped,
  recoveryEnabled,
  botEntryLoaded,
  EagerEntry,
  LazyEntryWithFallback,
  onOpenBot,
  onEditGroup,
  onDeleteGroup,
  onShortcutWorkersChange,
  review,
  reviewBot,
  renameProps,
  selectionForEntry
}: {
  entry: BotSidebarRowItem
  index: number
  fallback: React.ReactNode
  previewRef?: React.RefCallback<HTMLDivElement>
  list: ReturnType<typeof useBotSidebarList>
  allBots: readonly Bot[]
  canReorder: boolean
  canDragFolders: boolean
  draggingId: string | null
  drag: ReturnType<typeof useBotSidebarReorder>
  focusRequest: ReturnType<typeof useBotSidebarSearch>['focusRequest']
  keyboardPreview: ReturnType<typeof cycle.useBotsActiveHome>['keyboardPreview']
  activeGroupId: string | null | undefined
  isActiveHome: (bot: Bot, homeId: string) => boolean
  tabScoped: boolean
  recoveryEnabled: boolean
  botEntryLoaded: boolean
  EagerEntry?: BotEntryComponent
  LazyEntryWithFallback: React.ComponentType<BotEntryFallbackProps>
  onOpenBot: () => void
  onEditGroup: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => void
  onShortcutWorkersChange?: React.ComponentProps<typeof BotSidebarEntry>['onShortcutWorkersChange']
  review: ReturnType<typeof useReviewFolder>
  reviewBot: (bot: Bot) => void
  renameProps: ReturnType<typeof useBotSidebarRename>['renameProps']
  selectionForEntry: ReturnType<typeof useBotSidebarSelection>['selectionForEntry']
}): React.ReactNode {
  if (entry.kind === 'host-header') {
    return (
      <BotHostSectionHeader
        row={entry}
        permissions={list.permissions}
        onReview={review}
        onToggle={() => appStoreActions.toggleCollapsedGroup(entry.collapseKey)}
      />
    )
  }
  if (entry.kind === 'folder') {
    const onPointerDown = (event: React.PointerEvent<HTMLElement>) =>
      drag.onHandlePointerDown(event, entry.id)
    return (
      <BotFolderRow
        row={entry}
        permissions={list.permissions}
        onReview={review}
        filtered={entry.folder.keys.some((key) => list.savedIds.has(key))}
        showFilterHint={list.arranged.length > 0}
        dragging={draggingId === entry.id}
        onPointerDown={canDragFolders ? onPointerDown : undefined}
      />
    )
  }
  const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
  const dragBucket = list.hostBucketById?.get(entry.id)
  const dragIndex = canReorder
    ? (list.hostBucketIndexById?.get(entry.id) ?? index - list.topCount)
    : undefined
  const hostBadge = list.hostBadgeFor(entry)
  const hideHostOrigin = list.suppressHostOriginFor(entry)
  const rename = renameProps(entry.id)
  const folder = list.folderOf(entry.id)
  const wrap = (child: React.ReactNode) =>
    folder ? (
      <div data-bot-parent-folder={folder.id} className="pl-3">
        {child}
      </div>
    ) : (
      child
    )
  if (entry.kind === 'group') {
    return wrap(
      <BotSidebarDragFrame
        id={entry.id}
        dragIndex={dragIndex}
        dragBucket={dragBucket}
        rowRef={rowRef}
      >
        <BotGroupRow
          group={entry.group}
          home={entry.home}
          members={botGroupMemberBots(entry.group, allBots)}
          isActive={!keyboardPreview && activeGroupId === entry.group.id}
          onOpen={onOpenBot}
          onManageMembers={() => onEditGroup(entry.group)}
          onDelete={() => onDeleteGroup(entry.group)}
          dragHandle={canReorder}
          hostBadge={hostBadge}
          {...rename}
          selection={selectionForEntry(entry)}
        />
      </BotSidebarDragFrame>
    )
  }
  const props = {
    bot: entry.bot,
    asks: list.permissions.get(botRefKey(entry.bot))?.length ?? 0,
    elsewhere: list.elsewhere.get(entry.id),
    home: entry.home,
    rowRef,
    isActive: isActiveHome(entry.bot, entry.home.id),
    isPreviewed: keyboardPreview?.botEntryKey === entry.id,
    onOpen: onOpenBot,
    dragIndex,
    dragBucket,
    hostBadge,
    hideHostOrigin,
    alwaysExpanded: tabScoped,
    ignoreSleepingWorkers: tabScoped,
    onShortcutWorkersChange,
    onReview: reviewBot,
    ...rename,
    selection: selectionForEntry(entry)
  }
  if (EagerEntry) {
    return wrap(<EagerEntry {...props} />)
  }
  if (!recoveryEnabled && !botEntryLoaded) {
    return fallback
  }
  return wrap(
    <LazyEntryWithFallback fallback={fallback} recoveryEnabled={recoveryEnabled} {...props} />
  )
}
