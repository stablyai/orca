import { Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QuickCommandPin } from '@/store/terminals/quick-commands/quick-command-pin'

export function QuickCommandPinButton({
  pin,
  commandKey,
  label,
  compact = false
}: {
  pin: QuickCommandPin
  commandKey: string
  label: string
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const pinned = pin.commandKey === commandKey
  const title = pinned
    ? t('quickCommands.unpin', 'Unpin {{label}} from this tab group', { label })
    : t('quickCommands.pin', 'Pin {{label}} to this tab group', { label })
  return (
    <span
      className={cn(
        'flex shrink-0',
        !pinned &&
          'can-hover:opacity-0 group-hover/qc:opacity-100 group-focus-within/qc:opacity-100 group-data-[selected=true]/qc:opacity-100'
      )}
    >
      <Button
        data-quick-command-pin=""
        type="button"
        variant={pinned ? 'ghost' : 'ghost-muted'}
        size={compact ? 'icon-xs' : 'icon-sm'}
        title={title}
        aria-label={title}
        aria-pressed={pinned}
        onPointerDown={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.stopPropagation()
          }
        }}
        onClick={(event) => {
          event.stopPropagation()
          pin.toggle(commandKey)
        }}
      >
        <Star fill={pinned ? 'currentColor' : 'none'} />
      </Button>
    </span>
  )
}
