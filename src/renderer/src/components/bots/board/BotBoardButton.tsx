import { SquareKanban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The Bots header's way to every bot's items on one board. */
export function BotBoardButton(): React.JSX.Element {
  const t = useTranslate()
  const active = useAppStoreKey('activeView', (view) => view === 'botBoard')
  const label = t('bots.board.title', 'Bot board')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          aria-label={label}
          data-active={active}
          aria-current={active ? 'page' : undefined}
          onClick={appStoreActions.openBotBoardPage}
        >
          <SquareKanban className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
