import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** Omit `reason` when the row already explains itself. */
export function RelayUnavailableBadge({ reason }: { reason?: string }): React.JSX.Element {
  const t = useTranslate()
  const label = t(
    'auto.components.settings.MobilePairingConnectionOptions.unavailable',
    'Unavailable'
  )
  if (!reason) {
    return <Badge variant="compactOutline">{label}</Badge>
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A focusable span: the badge sits inside a radio row, which must not nest a button. */}
        <Badge variant="compactOutline" tabIndex={0}>
          {label}
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} wrap="normal" className="max-w-72">
        {reason}
      </TooltipContent>
    </Tooltip>
  )
}
