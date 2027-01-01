import { RedoDot } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { AccountTextTooltip } from './account-cut-text'

/** Level with the name, which moves up when the row has a second line. */
export const PAUSED_MARK_POSITION_CLASS =
  'absolute left-0 top-1/2 z-10 -translate-y-1/2 text-muted-foreground group-data-[detail]/account-card:top-[calc(50%-8px)] @max-[580px]:top-[22px]!'

/** The pause sign on an account row whose accounts can't be reordered here. */
export function PausedAccountMark(): React.JSX.Element {
  const label = useTranslate()('accounts.pause.badgeTooltip', 'Paused from automatic switching')
  return (
    <AccountTextTooltip text={label}>
      <span
        role="img"
        tabIndex={0}
        aria-label={label}
        className={cn(
          PAUSED_MARK_POSITION_CLASS,
          'flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring'
        )}
      >
        <RedoDot aria-hidden="true" className="size-3.5" />
      </span>
    </AccountTextTooltip>
  )
}
