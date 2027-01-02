import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useInvertedSurface } from './inverted-surface-context'

function KeyCap({
  label,
  className
}: {
  label: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex min-w-6 items-center justify-center rounded border border-border/80 bg-secondary/70 px-1.5 py-0.5 text-xs font-medium text-muted-foreground shadow-sm',
        className
      )}
    >
      {label}
    </span>
  )
}

type ShortcutKeyComboProps = {
  keys: string[]
  className?: string
  separatorClassName?: string
  // Override cap colors when chips sit on a non-default surface (e.g. a filled primary card).
  keyCapClassName?: string
  /** Small separate caps for compact labels, a single chip for the whole chord, or bare keys inside a badge. */
  size?: 'default' | 'compact' | 'chip' | 'badge' | 'settings'
  /** A faint tint of the surface's own text color instead of a secondary cap. Defaults to on in inverted surfaces. */
  onFill?: boolean
  renderKey?: (key: string) => React.ReactNode
  // Double taps use repeated labels/glyphs with a space instead of +.
  doubleTap?: boolean
}

export function ShortcutKeyCombo({
  keys,
  className,
  separatorClassName,
  keyCapClassName,
  size = 'default',
  onFill,
  renderKey,
  doubleTap = false
}: ShortcutKeyComboProps): React.JSX.Element {
  const t = useTranslate()
  const isMac = navigator.userAgent.includes('Mac')
  const invertedSurface = useInvertedSurface()
  const filled = onFill ?? invertedSurface
  const badge = size === 'badge'
  const chip = size === 'chip' || badge
  const settings = size === 'settings'

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1',
        settings && 'flex-wrap justify-end @max-[240px]/shortcut-row:gap-0.5',
        chip && 'shrink-0 gap-0.5 rounded bg-foreground/5 px-1 text-muted-foreground',
        badge && 'bg-transparent px-0',
        className
      )}
      title={
        doubleTap && keys.length > 0
          ? t('auto.components.ShortcutKeyCombo.07eb4985a1', 'Double-tap {{value0}}', {
              value0: keys[0]
            })
          : undefined
      }
    >
      {keys.map((key, index) => (
        <React.Fragment key={`${key}-${index}`}>
          <KeyCap
            label={renderKey ? renderKey(key) : key}
            className={cn(
              settings &&
                '@max-[240px]/shortcut-row:min-w-4 @max-[240px]/shortcut-row:px-0.5 @max-[240px]/shortcut-row:text-2xs',
              (chip || size === 'compact') && 'min-w-0 px-1 py-0 text-2xs shadow-none',
              filled && 'border-0 bg-current/15 text-current shadow-none',
              chip && 'border-0 bg-transparent px-0 font-normal',
              badge && 'leading-none font-medium text-foreground',
              keyCapClassName
            )}
          />
          {/* Mac uses adjacent glyphs; Windows/Linux use +. Double taps use a space. */}
          {!isMac && !doubleTap && index < keys.length - 1 ? (
            <span
              className={
                separatorClassName ??
                cn(
                  'mx-0.5 text-xs',
                  filled ? 'text-current/70' : 'text-muted-foreground',
                  settings && '@max-[240px]/shortcut-row:mx-0 @max-[240px]/shortcut-row:text-2xs',
                  chip && 'mx-0 text-2xs'
                )
              }
            >
              +
            </span>
          ) : null}
        </React.Fragment>
      ))}
    </span>
  )
}
