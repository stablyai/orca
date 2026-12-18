import type { ComponentProps, CSSProperties, ReactNode, Ref } from 'react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Link2, MessageSquare, PanelLeft } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry as Entry } from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotFolderDialogState } from './BotFolderDialogs'
import { BotAvatar } from './BotAvatar'
import { BotGroupRow } from './BotGroupRow'
import { openBotFromSidebar } from './BotRow'
import type { BotSidebarEntry } from './BotSidebarEntry'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotSidebarFolderRow } from './BotSidebarFolderRow'
import type { BotSidebarTreeRow } from '../../../../shared/bots/bot-sidebar-folder-rows'
import type { BotSidebarFolderSummary } from './bot-sidebar-folder-summary'
import type { BotSidebarBodyLocation } from '../../../../shared/bots/bot-sidebar-body-location'
import { BotGroupLinkRemoveMenuItem } from './BotRowContextMenu'
import { canRevealBotSidebarEntry, revealBotSidebarRow } from './reveal-bot-sidebar-row'
import type { BotWindowEntryWorkersHandler } from './bot-window-scope'
import type { BotSidebarRowSelection } from './use-bot-sidebar-selection'

type TreeRow = BotSidebarTreeRow<Entry<Bot, BotGroup, FolderWorkspace>>

export function BotSidebarTreeEntry({
  row,
  drag,
  onOpen,
  onFolderAction,
  onToggleFolder,
  onToggleGroup,
  onManageMembers,
  onRemoveLink,
  onDeleteGroup,
  groupsByKey,
  membersByGroup,
  activeGroupId,
  isActiveHome,
  pendingRenameKey,
  onRenameConsumed,
  folderSummaries,
  selection,
  onNewFolder,
  alwaysExpanded,
  ignoreSleepingWorkers,
  onShortcutWorkersChange,
  folderDrag,
  dropTarget,
  bodyLocationByBotKey,
  rowRef,
  renderBot
}: {
  row: TreeRow
  drag?: BotSidebarEntryDrag
  onOpen: () => void
  onFolderAction: (state: BotFolderDialogState) => void
  onToggleFolder: (id: string) => void
  onToggleGroup: (id: string) => void
  onManageMembers: (group: BotGroup) => void
  onRemoveLink: (group: BotGroup, bot: Bot) => void
  onDeleteGroup: (group: BotGroup) => void
  groupsByKey: ReadonlyMap<string, BotGroup>
  membersByGroup: ReadonlyMap<string, readonly Bot[]>
  activeGroupId: string | null
  isActiveHome: (bot: Bot, homeId: string) => boolean
  pendingRenameKey: string | null
  onRenameConsumed: (id: string) => void
  folderSummaries: ReadonlyMap<string, BotSidebarFolderSummary>
  selection?: BotSidebarRowSelection
  onNewFolder?: (entryKeys: readonly string[]) => void
  alwaysExpanded: boolean
  ignoreSleepingWorkers: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  folderDrag?: BotSidebarEntryDrag
  dropTarget?: boolean
  bodyLocationByBotKey: ReadonlyMap<string, BotSidebarBodyLocation>
  rowRef?: Ref<HTMLDivElement>
  renderBot: (props: ComponentProps<typeof BotSidebarEntry>) => ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  if (row.kind === 'folder') {
    return (
      <BotSidebarFolderRow
        folder={row.folder}
        depth={row.depth}
        expanded={row.expanded}
        hasChildren={row.hasChildren}
        summary={folderSummaries.get(row.folder.id)}
        onToggle={() => onToggleFolder(row.folder.id)}
        onAction={onFolderAction}
        drag={folderDrag}
        dropTarget={dropTarget}
      />
    )
  }
  const { entry } = row
  const style: CSSProperties | undefined = row.depth
    ? { paddingInlineStart: `min(${row.depth * 12}px, 40%)` }
    : undefined

  if (row.kind === 'member') {
    if (entry.kind !== 'bot') {
      return null
    }
    const { bot } = entry
    const group = groupsByKey.get(row.parentId)
    const location = bodyLocationLabel(t, bodyLocationByBotKey.get(entry.id))
    const linkLabel = t('bots.groups.linkLabel', 'Link to {{name}} · {{location}}', {
      name: bot.name,
      location
    })
    return (
      <div style={style}>
        <BotSidebarDragFrame id={row.id} drag={drag} rowRef={rowRef} dropTarget={dropTarget}>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="group/bot-link-row w-full min-w-0 justify-start"
                onClick={() => openBotFromSidebar(bot, onOpen)}
                title={linkLabel}
                aria-label={linkLabel}
                data-bot-sidebar-drop-row=""
                data-project-group-header-drag-handle={drag?.onPointerDown ? '' : undefined}
              >
                <BotAvatar bot={bot} className="size-5 shrink-0 rounded text-2xs" />
                <Link2 className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate text-muted-foreground group-hover/bot-link-row:text-foreground">
                  {bot.name}
                </span>
              </Button>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-52">
              <ContextMenuItem onSelect={() => openBotFromSidebar(bot, onOpen)}>
                <MessageSquare className="size-3.5" />
                {t('bots.groups.openBotLink', 'Open bot')}
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() =>
                  revealBotSidebarRow({
                    sidebarKey: entry.id,
                    isCurrent: () =>
                      canRevealBotSidebarEntry({
                        kind: 'bot',
                        paused: bot.paused,
                        hostId: bot.hostId
                      }),
                    focusName: false
                  })
                }
              >
                <PanelLeft className="size-3.5" />
                {t('bots.groups.showBodyMenu', 'Show bot in sidebar')}
              </ContextMenuItem>
              {group ? (
                <BotGroupLinkRemoveMenuItem
                  group={group}
                  bot={bot}
                  onRemoveLink={onRemoveLink}
                  separator
                />
              ) : null}
            </ContextMenuContent>
          </ContextMenu>
        </BotSidebarDragFrame>
      </div>
    )
  }
  if (entry.kind === 'group') {
    const { group } = entry
    return (
      <div style={style}>
        <BotSidebarDragFrame id={row.id} drag={drag} rowRef={rowRef} dropTarget={dropTarget}>
          <BotGroupRow
            group={group}
            home={entry.home}
            members={membersByGroup.get(entry.id) ?? []}
            isActive={activeGroupId === entry.id}
            onOpen={onOpen}
            onManageMembers={() => onManageMembers(group)}
            expanded={row.expanded}
            onToggle={() => onToggleGroup(entry.id)}
            onDelete={() => onDeleteGroup(group)}
            dragHandle={drag?.onPointerDown !== undefined}
            onNewFolder={onNewFolder}
            beginRename={pendingRenameKey === entry.id}
            onBeginRenameConsumed={() => onRenameConsumed(entry.id)}
            selection={selection}
          />
        </BotSidebarDragFrame>
      </div>
    )
  }
  const linkGroup = row.parentId ? groupsByKey.get(row.parentId) : undefined
  return (
    <div style={style}>
      {renderBot({
        bot: entry.bot,
        home: entry.home,
        isActive: isActiveHome(entry.bot, entry.home.id),
        onOpen,
        drag,
        dropTarget,
        rowRef,
        selection,
        alwaysExpanded,
        ignoreSleepingWorkers,
        onShortcutWorkersChange,
        beginRename: pendingRenameKey === entry.id,
        onBeginRenameConsumed: () => onRenameConsumed(entry.id),
        onNewFolder,
        linkGroup,
        onRemoveLink
      })}
    </div>
  )
}

function bodyLocationLabel(
  t: ReturnType<typeof useTranslate>,
  location: BotSidebarBodyLocation | undefined
): string {
  if (location?.kind === 'folder') {
    return t('bots.groups.bodyLocationFolder', 'bot in folder “{{name}}”', {
      name: location.name
    })
  }
  if (location?.kind === 'group') {
    return t('bots.groups.bodyLocationGroup', 'bot in group chat “{{name}}”', {
      name: location.name
    })
  }
  return t('bots.groups.bodyLocationRoot', 'bot at the top level')
}
