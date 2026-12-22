import { RotateCcw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from './button'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

export type FieldResetButtonProps = {
  onReset: () => void
  disabled?: boolean
  /** Defaults to "Reset to default". */
  ariaLabel?: string
  /** Anchor inside a `relative` field wrapper: centered for inputs, top-right for textareas. */
  placement?: 'center' | 'top-right'
  className?: string
}

/** Trailing in-field reset icon button; render only when the field's value differs from default. */
export function FieldResetButton({
  onReset,
  disabled,
  ariaLabel,
  placement = 'center',
  className
}: FieldResetButtonProps): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.sidebar.HostRenameDialog.4d5e6f7a8b', 'Reset to default')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          disabled={disabled}
          aria-label={ariaLabel ?? label}
          className={cn(
            'absolute',
            // Top-right clears a classic textarea scrollbar; pair it with pr-10 on the field.
            placement === 'top-right' ? 'top-1.5 right-4' : 'top-1/2 right-1 -translate-y-1/2',
            className
          )}
          onClick={onReset}
        >
          <RotateCcw className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
