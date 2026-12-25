import { Check, RedoDot } from 'lucide-react'
import { useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

const ICON_CLASS = 'size-3.5 stroke-[1.5] text-muted-foreground'

/** The one mark left of an account's name: a check in use, else a skip arrow while automatic switching passes it over. */
export function AccountStateMark({
  active,
  paused,
  keyboardOpen = false
}: {
  active: boolean
  paused: boolean
  /** Opens the tooltip while the row holding the mark has keyboard focus, as menus never Tab into it. */
  keyboardOpen?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  // Why: Escape closes a keyboard-opened tooltip until focus leaves the row, so the next Escape reaches the menu.
  const [dismissed, setDismissed] = useState(false)
  if (dismissed && !keyboardOpen) {
    setDismissed(false)
  }
  if (!paused) {
    return active ? (
      <>
        <Check className={ICON_CLASS} />
        <span className="sr-only">
          {t('auto.components.status.bar.StatusBar.ff0fbe9311', 'Active')}
        </span>
      </>
    ) : null
  }
  const meaning = active
    ? t('accounts.pause.inUseTooltip', 'In use, paused from automatic switching')
    : t('accounts.pause.badgeTooltip', 'Paused from automatic switching')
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
        {/* The hit area is larger than the icon, so the mark is easy to point at. */}
        <span className="pointer-events-auto relative flex before:absolute before:-inset-x-1.5 before:-inset-y-2.5">
          {active ? <Check className={ICON_CLASS} /> : <RedoDot className={ICON_CLASS} />}
          <span className="sr-only">{meaning}</span>
        </span>
      </TooltipTrigger>
      {/* Why left: above, it would cover the previous account's name. */}
      <TooltipContent side="left" sideOffset={6}>
        {meaning}
      </TooltipContent>
    </Tooltip>
  )
}
