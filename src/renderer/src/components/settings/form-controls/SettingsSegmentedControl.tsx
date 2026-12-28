import { useRef } from 'react'
import type React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { cn } from '@/lib/class-names'

type SegmentedOption<T extends string | number> = {
  value: T
  label: React.ReactNode
  disabled?: boolean
  ariaLabel?: string
  tooltip?: React.ReactNode
}

type SettingsSegmentedControlProps<T extends string | number> = {
  value: T
  onChange: (value: T) => void
  options: readonly SegmentedOption<T>[]
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  size?: 'icon' | 'sm' | 'md'
  equalWidth?: boolean
  wrap?: boolean
  overlayTooltip?: boolean
}

function findNextEnabledIndex<T extends string | number>(
  options: readonly SegmentedOption<T>[],
  startIndex: number,
  step: 1 | -1 | 'first' | 'last'
): number {
  const count = options.length
  if (count === 0) {
    return -1
  }
  if (step === 'first') {
    return options.findIndex((opt) => !opt.disabled)
  }
  if (step === 'last') {
    for (let i = count - 1; i >= 0; i -= 1) {
      if (!options[i].disabled) {
        return i
      }
    }
    return -1
  }
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (startIndex + step * offset + count) % count
    if (!options[candidate].disabled) {
      return candidate
    }
  }
  return -1
}

export function SettingsSegmentedControl<T extends string | number>({
  value,
  onChange,
  options,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  size = 'md',
  equalWidth = false,
  wrap: wrapOverride,
  overlayTooltip = false
}: SettingsSegmentedControlProps<T>): React.JSX.Element {
  const wrap = wrapOverride ?? (size !== 'icon' && !equalWidth)
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])
  const activeIndex = options.findIndex((opt) => opt.value === value && !opt.disabled)
  const firstEnabledIndex = options.findIndex((opt) => !opt.disabled)
  const tabStopIndex = activeIndex !== -1 ? activeIndex : firstEnabledIndex

  const moveSelection = (startIndex: number, step: 1 | -1 | 'first' | 'last'): void => {
    const nextIndex = findNextEnabledIndex(options, startIndex, step)
    if (nextIndex !== -1) {
      if (options[nextIndex].value !== value) {
        onChange(options[nextIndex].value)
      }
      buttonRefs.current[nextIndex]?.focus()
    }
  }

  return (
    <div
      role="radiogroup"
      data-slot="segmented-control"
      data-size={size}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      className={cn(
        'inline-flex items-center rounded-md border border-border bg-background/50 p-0.5',
        size === 'icon' && 'gap-0.5',
        equalWidth && 'w-full',
        wrap && 'max-w-full flex-wrap'
      )}
    >
      {options.map((opt, index) => {
        const active = opt.value === value
        // Keep unavailable options with explanatory tooltips reachable by Tab while enabled radios rove on arrows.
        const tabIndex = index === tabStopIndex || (opt.disabled && opt.tooltip != null) ? 0 : -1
        const button = (
          <button
            key={String(opt.value)}
            ref={(el) => {
              buttonRefs.current[index] = el
            }}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={opt.ariaLabel}
            tabIndex={tabIndex}
            // Keep unavailable options focusable for explanatory tooltips; the click guard enforces aria-disabled.
            aria-disabled={opt.disabled}
            onClick={() => {
              if (!opt.disabled) {
                onChange(opt.value)
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault()
                moveSelection(index, 1)
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault()
                moveSelection(index, -1)
              } else if (event.key === 'Home') {
                event.preventDefault()
                moveSelection(index, 'first')
              } else if (event.key === 'End') {
                event.preventDefault()
                moveSelection(index, 'last')
              }
            }}
            className={cn(
              'rounded-sm text-center outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
              size === 'icon'
                ? 'grid h-[26px] w-7 place-items-center'
                : size === 'sm'
                  ? 'px-2.5 py-0.5 text-xs'
                  : 'px-3 py-1 text-sm',
              equalWidth && (wrap ? 'flex-1' : 'min-w-0 flex-1 wrap-anywhere'),
              wrap && size !== 'icon' && 'grow [overflow-wrap:anywhere]',
              active && opt.disabled && 'cursor-not-allowed',
              active
                ? 'bg-accent font-medium text-accent-foreground'
                : opt.disabled
                  ? 'cursor-not-allowed text-muted-foreground/50'
                  : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {opt.label}
          </button>
        )
        if (opt.tooltip == null) {
          return button
        }
        return (
          <Tooltip key={String(opt.value)}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent
              side="top"
              sideOffset={4}
              style={overlayTooltip ? { zIndex: 110 } : undefined}
            >
              {opt.tooltip}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
