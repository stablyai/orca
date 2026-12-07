import { SquareKanban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'

/** Opens or closes the Bots board from the Bots header, beside search. */
export function BotDashboardButton(): React.JSX.Element {
  const t = useTranslate()
  const open = useAppStore((s) => s.botDashboardDrawerOpen)
  const setOpen = useAppStore((s) => s.setBotDashboardDrawerOpen)
  const label = t('botDashboard.open', 'Bots board')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          aria-label={label}
          aria-pressed={open}
          onClick={() => setOpen(!open)}
        >
          <SquareKanban className="size-3.5" strokeWidth={2.25} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
