import type { GestureResponderEvent } from 'react-native'
import type { TerminalShortcutModifier } from '../../key-input/terminal-accessory-keys'
import type { StickyModifiers } from '../../key-input/terminal-sticky-modifiers'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Text } from '../../../ui/components/Text'
import { cn, Pressable } from '../../../ui/primitives'
import { TERMINAL_KEY_HIT_SLOP } from './terminal-dock-styles'
import { KeyCap } from './terminal-key-cap'

// Shift is on the keyboard itself; ⇧Tab and the rest of the Shift combos sit under ⋯.
const LATCHES: readonly { id: 'ctrl' | 'alt'; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' }
]

/**
 * Ctrl and Alt on the key row: a tap holds one for the next key (a brand ring), a double tap locks
 * it (brand fill). Assistive tech hears which.
 */
export function MobileSessionLatchKeys({
  modifiers,
  disabled,
  onPressIn,
  onPress
}: {
  modifiers: StickyModifiers
  disabled: boolean
  onPressIn: () => void
  onPress: (modifier: TerminalShortcutModifier, event: GestureResponderEvent) => void
}) {
  const t = useMobileTranslation()
  const names: Record<'ctrl' | 'alt', string> = {
    ctrl: t('session.accessoryKeys.control', 'Control'),
    alt: t('session.accessoryKeys.alt', 'Alt')
  }
  const states = {
    once: t('session.accessoryKeys.latchOnce', 'For the next key'),
    locked: t('session.accessoryKeys.latchLocked', 'Locked')
  }
  return LATCHES.map(({ id, label }) => {
    const latch = modifiers[id]
    return (
      <Pressable
        key={id}
        disabled={disabled}
        hitSlop={TERMINAL_KEY_HIT_SLOP}
        onPressIn={onPressIn}
        onPress={(event) => onPress(id, event)}
        accessibilityRole="button"
        accessibilityLabel={names[id]}
        accessibilityState={{ selected: latch !== 'off' }}
        aria-valuetext={latch !== 'off' ? states[latch] : undefined}
      >
        {({ pressed }) => (
          <KeyCap
            pressed={pressed}
            tone={latch === 'locked' ? 'brand' : 'fill'}
            disabled={disabled}
            // Every latch carries the 1 pt border, so arming one doesn't widen it.
            className={cn(
              'h-8 min-w-9 gap-1 rounded-md border px-2',
              latch === 'once' ? 'border-brand' : 'border-transparent'
            )}
          >
            <Text
              variant="mono"
              weight="medium"
              tone={latch === 'locked' ? 'onBrand' : 'foreground'}
            >
              {label}
            </Text>
          </KeyCap>
        )}
      </Pressable>
    )
  })
}
