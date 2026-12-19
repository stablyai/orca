import { Pause } from 'lucide-react'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** Marks an account paused from automatic switching; sits outside the row's dimmed text. */
export function PausedAccountBadge({
  keyboardOpen = false
}: {
  /** Opens the tooltip while the row holding the badge has keyboard focus, as menus never Tab into it. */
  keyboardOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  // Why: Escape closes a keyboard-opened tooltip until focus leaves the row, so the next Escape reaches the menu.
  const [dismissed, setDismissed] = useState(false)
  if (dismissed && !keyboardOpen) {
    setDismissed(false)
  }
  return (
    <Tooltip
      open={(keyboardOpen && !dismissed) || open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next && keyboardOpen) {
          setDismissed(true)
        }
      }}
    >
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
