import { RotateCcw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from './button'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

export type FieldResetButtonProps = {
  onReset: () => void
  disabled?: boolean
  /** Names the field for screen readers: "Reset <field> to default". */
  fieldLabel?: string
  /** Replaces the accessible name built from `fieldLabel`. */
  ariaLabel?: string
  /** Defaults to "Reset to default". */
  tooltip?: string
  /** For fields that save on blur and remount: a press must not blur the field and lose the click. */
  keepFieldFocus?: boolean
  /** Anchor inside a `relative` field wrapper: centered for inputs, top-right for textareas. */
  placement?: 'center' | 'top-right'
  className?: string
}

/** Trailing in-field reset icon button; render only when the field's value differs from default. */
export function FieldResetButton({
  onReset,
  disabled,
  fieldLabel,
  ariaLabel,
  tooltip,
  keepFieldFocus = false,
  placement = 'center',
  className
}: FieldResetButtonProps): React.JSX.Element {
  const t = useTranslate()
  const label = tooltip ?? t('components.ui.fieldReset.toDefault', 'Reset to default')
  const fieldName = fieldLabel
    ? t('components.ui.fieldReset.fieldToDefault', 'Reset {{field}} to default', {
        field: fieldLabel
      })
    : label

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          disabled={disabled}
          aria-label={ariaLabel ?? fieldName}
          className={cn(
            'absolute',
            // Top-right clears a classic textarea scrollbar.
            placement === 'top-right' ? 'top-1.5 right-4' : 'top-1/2 right-1 -translate-y-1/2',
            className
          )}
          onMouseDown={keepFieldFocus ? (event) => event.preventDefault() : undefined}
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
