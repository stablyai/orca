import { Pause } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** Marks an account paused from automatic switching; sits outside the row's dimmed text. */
export function PausedAccountBadge(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why a focusable span: the badge sits inside clickable rows that must not nest buttons. */}
        <Badge
          variant="accountIconTag"
          role="img"
          tabIndex={0}
          aria-label={t('accounts.pause.badge', 'Paused')}
          data-paused-badge=""
          className="pointer-events-auto"
        >
          <Pause aria-hidden="true" className="size-2.5" />
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {t('accounts.pause.badgeTooltip', 'Paused from automatic switching')}
      </TooltipContent>
    </Tooltip>
  )
}
