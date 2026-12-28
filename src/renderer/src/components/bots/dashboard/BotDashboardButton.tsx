import { SquareKanban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { canOpenAgentDashboardPopout } from '@/components/dashboard/settings/agent-dashboard-open-mode'

/** Opens or closes the Bots board from the Bots header, beside search. */
export function BotDashboardButton(): React.JSX.Element {
  const t = useTranslate()
  const open = useAppStoreKey('botDashboardDrawerOpen')
  const setOpen = appStoreActions.setBotDashboardDrawerOpen
  // A browser tab cannot open a second window, so a web client keeps the in-window board.
  const popout = useAppStoreKey(
    'settings',
    (settings) => settings?.botDashboardMode === 'popout' && canOpenAgentDashboardPopout()
  )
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
          aria-pressed={popout ? undefined : open}
          onClick={() => (popout ? void window.api.dashboard.openBotPopout?.() : setOpen(!open))}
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
