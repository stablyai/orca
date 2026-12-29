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
  /** When present with 2+ chords, renders a multi-key sequence with space between chords. */
  chords?: readonly (readonly string[])[]
  className?: string
  separatorClassName?: string
  // Override cap colors when chips sit on a non-default surface (e.g. a filled primary card).
  keyCapClassName?: string
  /** `compact`: a small flat cap that sits inside a line of text or a button label. */
  size?: 'default' | 'compact'
  /** A faint tint of the surface's own text color instead of a secondary cap. Defaults to on in inverted surfaces. */
  onFill?: boolean
  renderKey?: (key: string) => React.ReactNode
  // Double taps use repeated labels/glyphs with a space instead of +.
  doubleTap?: boolean
}

export function ShortcutKeyCombo({
  keys,
  chords,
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

  const renderChordKeys = (chordKeys: readonly string[], keyPrefix: string): React.JSX.Element => {
    const seen = new Map<string, number>()
    const keyed = chordKeys.map((key) => {
      const count = (seen.get(key) ?? 0) + 1
      seen.set(key, count)
      return { key, id: `${keyPrefix}:${key}#${count}` }
    })
    return (
      <span className="inline-flex items-center gap-1">
        {keyed.map((entry, position) => (
          <React.Fragment key={entry.id}>
            <KeyCap
              label={renderKey ? renderKey(entry.key) : entry.key}
              className={cn(
                size === 'compact' && 'min-w-0 px-1 py-0 text-2xs shadow-none',
                filled && 'border-0 bg-current/15 text-current shadow-none',
                keyCapClassName
              )}
            />
            {/* Mac uses adjacent glyphs; Windows/Linux use +. Double taps use a space. */}
            {!isMac && !doubleTap && position < keyed.length - 1 ? (
              <span
                className={
                  separatorClassName ??
                  cn('mx-0.5 text-xs', filled ? 'text-current/70' : 'text-muted-foreground')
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

  if (chords && chords.length > 1) {
    const seenChords = new Map<string, number>()
    const keyedChords = chords.map((chordKeys) => {
      const label = chordKeys.join('+')
      const count = (seenChords.get(label) ?? 0) + 1
      seenChords.set(label, count)
      return { chordKeys, id: `${label}#${count}` }
    })
    return (
      <span className={cn('inline-flex items-center gap-2', className)}>
        {keyedChords.map(({ chordKeys, id }) => (
          <React.Fragment key={id}>{renderChordKeys(chordKeys, id)}</React.Fragment>
        ))}
      </span>
    )
  }

  return (
    <span
      className={cn('inline-flex items-center gap-1', className)}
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
              size === 'compact' && 'min-w-0 px-1 py-0 text-2xs shadow-none',
              filled && 'border-0 bg-current/15 text-current shadow-none',
              keyCapClassName
            )}
          />
          {/* Mac uses adjacent glyphs; Windows/Linux use +. Double taps use a space. */}
          {!isMac && !doubleTap && index < keys.length - 1 ? (
            <span
              className={
                separatorClassName ??
                cn('mx-0.5 text-xs', filled ? 'text-current/70' : 'text-muted-foreground')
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
