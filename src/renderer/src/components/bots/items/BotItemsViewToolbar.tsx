import { Clock, Columns3, List, Maximize2, Minimize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useRightSidebarPanelWidth } from '@/components/right-sidebar/layout/use-right-sidebar-panel-width'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import type { BotItemStatus } from '../../../../../shared/bots/bot-items'
import { botItemGroupName } from '../../../../../shared/bots/bot-item-status-name'
import type { projectBotItemsBoardColumns } from '../../../../../shared/bots/bot-item-board-columns'
import type { BotItemsViewMode } from './use-bot-items-view-mode'

export const boardColor: Record<BotItemStatus, string> = {
  needs_you: 'var(--agent-question)',
  working: 'var(--agent-working)',
  waiting: 'var(--muted-foreground)',
  planned: 'var(--muted-foreground)',
  done: 'var(--status-success)',
  canceled: 'var(--muted-foreground)'
}

function BoardWidthButton(): React.JSX.Element | null {
  const t = useTranslate()
  const { renderedWidth, maxWidth } = useRightSidebarPanelWidth()
  const restoreWidth = useAppStoreKey('rightSidebarRestoreWidth')
  if (maxWidth <= 360) {
    return null
  }
  const expanded = restoreWidth !== null || renderedWidth >= Math.min(600, maxWidth)
  const label = expanded
    ? t('bots.items.board.restore', 'Restore sidebar width')
    : t('bots.items.board.expand', 'Expand board')
  const resize = (): void => {
    if (expanded) {
      appStoreActions.setRightSidebarWidth(Math.min(maxWidth, restoreWidth ?? 360))
    } else {
      appStoreActions.setRightSidebarWidth(Math.min(maxWidth, 760), { restoreWidth: renderedWidth })
    }
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} onClick={resize}>
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function BotItemsViewToolbar({
  mode,
  setMode,
  board,
  snoozed,
  onSnoozed
}: {
  mode: BotItemsViewMode
  setMode: (mode: BotItemsViewMode) => void
  board: ReturnType<typeof projectBotItemsBoardColumns>
  snoozed: boolean
  onSnoozed: (show: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { columns, done, activeTotal, snoozedItems } = board
  const label = botItemGroupName('snoozed', t)
  const snoozedLabel = `${label} (${snoozedItems.length})`
  return (
    <div className="flex min-w-0 items-center gap-2 text-2xs text-muted-foreground @max-[284px]:gap-1">
      <div className="flex h-1 min-w-0 w-[68px] overflow-hidden rounded-full bg-muted" aria-hidden>
        {columns.map(({ id, percent }) => (
          <span key={id} style={{ width: `${percent}%`, backgroundColor: boardColor[id] }} />
        ))}
      </div>
      <span
        role="img"
        className="shrink-0 whitespace-nowrap tabular-nums"
        aria-label={t('bots.items.board.progress', '{{done}} of {{total}} done', {
          done,
          total: activeTotal
        })}
      >
        {activeTotal ? `${done}/${activeTotal}` : '0%'}
      </span>
      <div className="ml-auto flex items-center gap-1">
        {mode === 'board' && snoozedItems.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Toggle
                size="toolbar-compact"
                variant="chip"
                pressed={snoozed}
                onPressedChange={onSnoozed}
                aria-label={snoozedLabel}
              >
                <Clock className="size-3" />
                <span className="@max-[440px]:sr-only">{label}</span>
                {snoozedItems.length}
              </Toggle>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {snoozedLabel}
            </TooltipContent>
          </Tooltip>
        )}
        {mode === 'board' && <BoardWidthButton />}
        <ToggleGroup
          type="single"
          size="xs"
          variant="segmented-pill"
          density="compact"
          value={mode}
          onValueChange={(value) => {
            if (value === 'board' || value === 'list') {
              setMode(value)
            }
          }}
          aria-label={t('bots.items.board.view', 'Item view')}
        >
          <ToggleGroupItem value="board">
            <Columns3 className="size-3.5" />
            <span className="@max-[284px]:sr-only">{t('bots.items.board.board', 'Board')}</span>
          </ToggleGroupItem>
          <ToggleGroupItem value="list">
            <List className="size-3.5" />
            <span className="@max-[284px]:sr-only">{t('bots.items.board.list', 'List')}</span>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
    </div>
  )
}
