import type React from 'react'
import type { ReactNode } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotSquad } from '../../../../shared/bots/bot-squads'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import type { BotSidebarRowSelection } from './BotSidebarRow'
import type { BotWindowEntryWorkersHandler } from './bot-window-scope'
import { BotSquadRow } from './BotSquadRow'
import type { BotSquadDialogMode } from './BotSquadDialog'
import type { DesktopBotSidebarDisplayRow } from './use-bot-sidebar-squad-rows'

type BotEntryProps = {
  bot: Bot
  home: Extract<DesktopBotSidebarDisplayRow, { kind: 'bot' }>['home']
  rowRef?: React.Ref<HTMLDivElement>
  isActive: boolean
  onOpen: () => void
  drag?: BotSidebarEntryDrag
  indented?: boolean
  onCreateSquadWithBot?: (botKey: string) => void
  alwaysExpanded?: boolean
  ignoreSleepingWorkers?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  beginRename: boolean
  onBeginRenameConsumed: () => void
  selection?: BotSidebarRowSelection
}

/** Renders a squad header, group chat row, or bot row in the virtualized Bots list. */
export function SidebarBotsRowEntry({
  entry,
  rowRef,
  entryDrag,
  bots,
  allBots,
  tabScoped,
  windowScoped,
  keyboardPreviewActive,
  activeGroupId,
  isActiveHome,
  selection,
  beginRename,
  onBeginRenameConsumed,
  onOpenBot,
  onToggleSquadFold,
  onOpenSquadChat,
  onEditSquad,
  onRemoveSquad,
  onEditGroup,
  onDeleteGroup,
  onlyBot,
  onShortcutWorkersChange,
  renderBot
}: {
  entry: DesktopBotSidebarDisplayRow
  rowRef?: React.Ref<HTMLDivElement>
  entryDrag: BotSidebarEntryDrag | undefined
  bots: readonly Bot[]
  allBots: readonly Bot[]
  tabScoped: boolean
  windowScoped: boolean
  keyboardPreviewActive: boolean
  activeGroupId: string | null | undefined
  isActiveHome: (bot: Bot, homeId: string) => boolean
  selection?: BotSidebarRowSelection
  beginRename: boolean
  onBeginRenameConsumed: () => void
  onOpenBot: () => void
  onToggleSquadFold: (squadId: string) => void
  onOpenSquadChat: (squad: BotSquad, linkedGroup: BotGroup | null) => void
  onEditSquad: (mode: BotSquadDialogMode) => void
  onRemoveSquad: (squad: BotSquad) => void
  onEditGroup: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => void
  onlyBot: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  renderBot: (props: BotEntryProps) => ReactNode
}): ReactNode {
  if (entry.kind === 'squad') {
    const squadMembers = entry.members.map((member) => member.bot)
    const squadGroup = entry.linkedGroup?.group ?? null
    return (
      <BotSidebarDragFrame id={entry.id} drag={entryDrag} rowRef={rowRef}>
        <BotSquadRow
          squad={entry.squad}
          folded={entry.folded}
          members={squadMembers}
          linkedGroup={squadGroup}
          summary={entry.summary}
          dragHandle={entryDrag !== undefined}
          onToggleFold={() => onToggleSquadFold(entry.squad.id)}
          onOpenSquadChat={() => onOpenSquadChat(entry.squad, squadGroup)}
          onManageMembers={() => onEditSquad({ kind: 'edit', squad: entry.squad })}
          onRename={() => onEditSquad({ kind: 'edit', squad: entry.squad, focusName: true })}
          onDelete={() => onRemoveSquad(entry.squad)}
        />
      </BotSidebarDragFrame>
    )
  }
  const rename = { beginRename, onBeginRenameConsumed }
  if (entry.kind === 'group') {
    return (
      <BotSidebarDragFrame
        id={entry.id}
        drag={entryDrag}
        rowRef={rowRef}
        indented={entry.depth === 1}
      >
        <BotGroupRow
          group={entry.group}
          home={entry.home}
          members={botGroupMemberBots(entry.group, tabScoped ? allBots : bots)}
          isActive={!keyboardPreviewActive && activeGroupId === entry.group.id}
          onOpen={onOpenBot}
          onManageMembers={() => onEditGroup(entry.group)}
          onDelete={() => onDeleteGroup(entry.group)}
          dragHandle={entryDrag !== undefined}
          {...rename}
          selection={selection}
        />
      </BotSidebarDragFrame>
    )
  }
  return renderBot({
    bot: entry.bot,
    home: entry.home,
    rowRef,
    isActive: isActiveHome(entry.bot, entry.home.id),
    onOpen: onOpenBot,
    drag: entryDrag,
    indented: entry.depth === 1,
    onCreateSquadWithBot: windowScoped
      ? undefined
      : (botKey) => onEditSquad({ kind: 'create', initialBotKey: botKey }),
    alwaysExpanded: onlyBot,
    ignoreSleepingWorkers: tabScoped,
    onShortcutWorkersChange,
    ...rename,
    selection
  })
}
