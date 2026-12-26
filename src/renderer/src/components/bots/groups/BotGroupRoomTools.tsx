// A room header's tools: search the group and open the room's canvas.
import { FileText, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botErrorText } from '../core/bot-presentation'
import { openBotGroupCanvas } from './bot-group-canvas-open'
import { BotGroupSearchPanel } from './BotGroupSearchPanel'

export function BotGroupRoomTools({
  group,
  threadId,
  searching,
  onSearching
}: {
  group: BotGroup
  threadId: string | undefined
  searching: boolean
  onSearching: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const searchLabel = t('bots.groups.search.open', 'Search this group')
  const canvasLabel = t('bots.groups.canvas.open', 'Open canvas')
  return (
    <div className="absolute right-2 flex items-center gap-0.5">
      <Popover open={searching} onOpenChange={onSearching}>
        <PopoverTrigger asChild>
          <Button variant="ghost-muted" size="icon-xs" aria-label={searchLabel} title={searchLabel}>
            <Search className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80">
          <BotGroupSearchPanel group={group} onOpened={() => onSearching(false)} />
        </PopoverContent>
      </Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={canvasLabel}
            onClick={() =>
              void openBotGroupCanvas(group, threadId).catch((error: unknown) =>
                toast.error(botErrorText(error))
              )
            }
          >
            <FileText className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {canvasLabel}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
