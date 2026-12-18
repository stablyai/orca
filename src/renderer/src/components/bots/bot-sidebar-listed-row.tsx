import {
  useEffect,
  useState,
  type JSX,
  type PointerEvent,
  type ReactNode,
  type RefCallback
} from 'react'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotSidebarFolderListRow } from '../../../../shared/bots/bot-sidebar-folders'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { pinCreatedBotSidebarFolder } from './bot-sidebar-virtual-scroll'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarFolderHeader } from './BotSidebarFolderHeader'
import type { BotSidebarRowSelection, BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import type { BotWindowEntryWorkersHandler } from './bot-window-scope'

type Entry = BotSidebarSelectionEntry

let pendingFolderRenameId: string | null = null

export function createNamedBotSidebarFolder(): void {
  const id = appStoreActions.createBotSidebarFolder(translate('bots.folders.newName', 'New folder'))
  if (!id) {
    return
  }
  pendingFolderRenameId = id
  pinCreatedBotSidebarFolder(`folder:${id}`)
}
// oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: the entry component's props are forwarded to the caller's row, not read here.
type LooseComponent = React.ComponentType<any>

type ListedRowContext = Omit<
  React.ComponentProps<typeof BotSidebarListedRow>,
  'row' | 'dragIndex' | 'offset' | 'rowRef' | 'fallback' | 'selection'
> & {
  dragIndexById: ReadonlyMap<string, number>
  offsets: ReadonlyMap<string, number> | undefined
  focusRefFor: (id: string) => RefCallback<HTMLDivElement> | undefined
  selectionForEntry: (entry: Entry) => BotSidebarRowSelection
}

export function botSidebarRowModel(input: {
  dragIndexById: ReadonlyMap<string, number>
  offsets: ReadonlyMap<string, number> | undefined
  draggingId: string | null
  draggable: boolean
  windowDrag: boolean
  onHandlePointerDown: (event: PointerEvent<HTMLElement>, id: string) => void
  pendingRenameKey: string | null
  folderTargets: boolean
  focusRequest: { refFor: (id: string) => RefCallback<HTMLDivElement> | undefined } | null
  recoveryEnabled: boolean
  EagerEntry: ListedRowContext['EagerEntry']
  BotEntry: ListedRowContext['BotEntry']
  renameConsumed: (id: string) => void
  selectionForEntry: (entry: Entry) => BotSidebarRowSelection
  onOpenBot: () => void
  bots: readonly Bot[]
  allBots: readonly Bot[]
  tabScoped: boolean
  activeGroupId: string | null | undefined
  keyboardPreview: { botEntryKey?: string } | null
  deleteGroup: (group: BotGroup) => unknown
  setEditingGroup: (group: BotGroup | 'new' | null) => void
  isActiveHome: (bot: Bot, homeId: string) => boolean
  singleBotExpanded: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
}): ListedRowContext {
  return {
    ...input,
    focusRefFor: (id) => input.focusRequest?.refFor(id),
    deleteGroup: (group) => void input.deleteGroup(group)
  }
}

export function renderBotSidebarListedRow(
  context: ListedRowContext,
  row: BotSidebarFolderListRow<Entry>,
  fallback: ReactNode,
  previewRef: RefCallback<HTMLDivElement> | undefined
): JSX.Element {
  const entryId = row.kind === 'entry' ? row.entry.id : undefined
  return (
    <BotSidebarListedRow
      {...context}
      row={row}
      dragIndex={entryId ? context.dragIndexById.get(entryId) : undefined}
      offset={entryId ? (context.offsets?.get(entryId) ?? 0) : 0}
      rowRef={entryId ? (context.focusRefFor(entryId) ?? previewRef) : undefined}
      fallback={fallback}
      selection={row.kind === 'entry' ? context.selectionForEntry(row.entry) : undefined}
    />
  )
}

/** One virtual row: a folder header, or a bot/group inside its folder target. */
export function BotSidebarListedRow({
  row,
  dragIndex,
  draggingId,
  offset,
  draggable,
  windowDrag,
  onHandlePointerDown,
  pendingRenameKey,
  folderTargets,
  rowRef,
  fallback,
  recoveryEnabled,
  EagerEntry,
  BotEntry,
  renameConsumed,
  selection,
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
  offset: number
  draggable: boolean
  windowDrag: boolean
  onHandlePointerDown: (event: PointerEvent<HTMLElement>, id: string) => void
  pendingRenameKey: string | null
  folderTargets: boolean
  rowRef: RefCallback<HTMLDivElement> | undefined
  fallback: ReactNode
  recoveryEnabled: boolean
  EagerEntry?: LooseComponent
  BotEntry: {
    isLoaded: () => boolean
    WithFallback: LooseComponent
  }
  renameConsumed: (id: string) => void
  selection: BotSidebarRowSelection | undefined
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
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const folderId = row.kind === 'folder' ? row.folder.id : null
  useEffect(() => {
    if (!folderId || pendingFolderRenameId !== folderId) {
      return
    }
    pendingFolderRenameId = null
    setRenamingFolderId(folderId)
  }, [folderId])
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
          offset,
          onPointerDown: (event) => onHandlePointerDown(event, entry.id)
        }
      : undefined
  const rename = {
    beginRename: pendingRenameKey === entry.id,
    onBeginRenameConsumed: () => renameConsumed(entry.id)
  }
  const body =
    entry.kind === 'group' ? (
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
          selection={selection}
        />
      </BotSidebarDragFrame>
    ) : (
      <BotSidebarEntryBody
        EagerEntry={EagerEntry}
        BotEntry={BotEntry}
        recoveryEnabled={recoveryEnabled}
        fallback={fallback}
        props={{
          bot: entry.bot,
          home: entry.home,
          rowRef,
          isActive: isActiveHome(entry.bot, entry.home.id),
          onOpen: onOpenBot,
          drag: entryDrag,
          alwaysExpanded: singleBotExpanded,
          ignoreSleepingWorkers: tabScoped,
          onShortcutWorkersChange,
          ...rename,
          selection
        }}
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

function BotSidebarEntryBody({
  EagerEntry,
  BotEntry,
  recoveryEnabled,
  fallback,
  props
}: {
  EagerEntry?: LooseComponent
  BotEntry: {
    isLoaded: () => boolean
    WithFallback: LooseComponent
  }
  recoveryEnabled: boolean
  fallback: ReactNode
  props: Record<string, unknown>
}): JSX.Element {
  const view = { ...props, fallback, recoveryEnabled }
  if (EagerEntry) {
    return <EagerEntry {...view} />
  }
  if (!recoveryEnabled && !BotEntry.isLoaded()) {
    return <>{fallback}</>
  }
  return <BotEntry.WithFallback {...view} />
}
