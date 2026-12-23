import type React from 'react'
import { Columns3, List, Plus } from 'lucide-react'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboTaskLayout } from './use-quibo-task-layout'

export function QuiboTasksToolbarActions({
  layout,
  onLayoutChange,
  onOpenNotion,
  onNewTicket,
  newTicketBlocked
}: {
  layout: QuiboTaskLayout
  onLayoutChange: (layout: QuiboTaskLayout) => void
  onOpenNotion: (() => void) | null
  onNewTicket: () => void
  /** Why no ticket can be added; null when one can. */
  newTicketBlocked: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ToggleGroup
        type="single"
        variant="outline"
        size="xs"
        value={layout}
        aria-label={t('quibo.shell.tasks.layout', 'Layout')}
        onValueChange={(next) => (next === 'list' || next === 'board') && onLayoutChange(next)}
      >
        <ToggleGroupItem value="list" className="h-7">
          <List className="size-3.5" />
          {t('quibo.shell.tasks.list', 'List')}
        </ToggleGroupItem>
        <ToggleGroupItem value="board" className="h-7">
          <Columns3 className="size-3.5" />
          {t('quibo.shell.tasks.board', 'Board')}
        </ToggleGroupItem>
      </ToggleGroup>
      {onOpenNotion ? (
        <Button variant="ghost" size="toolbar" onClick={onOpenNotion}>
          <NotionIcon className="size-3.5" />
          {t('quibo.shell.notion.open', 'Notion')}
        </Button>
      ) : null}
      {/* Why aria-disabled, not disabled: it keeps focus and hover, so the tooltip can say why. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="toolbar"
            aria-disabled={newTicketBlocked !== null || undefined}
            onClick={() => newTicketBlocked === null && onNewTicket()}
          >
            <Plus className="size-3.5" />
            {t('quibo.shell.tasks.newTicket', 'New ticket')}
          </Button>
        </TooltipTrigger>
        {newTicketBlocked ? (
          <TooltipContent side="bottom">{newTicketBlocked}</TooltipContent>
        ) : null}
      </Tooltip>
    </>
  )
}
