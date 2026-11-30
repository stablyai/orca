import { useState, type ReactNode } from 'react'
import { Pressable, Text, View, type PressableProps } from 'react-native'
import { Check, type LucideIcon } from 'lucide-react-native'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { terminalDockStylesSheet } from './terminal-dock-styles'
import type { KeyRowTouch } from './use-terminal-key-row-touch'

/** A full-size key that rings itself while the keyboard or assistive tech has it, in the app's accent. */
export function PhoneDockKey({ style, onFocus, onBlur, ...props }: PressableProps) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const [focused, setFocused] = useState(false)
  return (
    <Pressable
      {...props}
      onFocus={(event) => {
        setFocused(focusVisible(event.target))
        onFocus?.(event)
      }}
      onBlur={(event) => {
        setFocused(false)
        onBlur?.(event)
      }}
      style={(state) => [
        typeof style === 'function' ? style(state) : style,
        focused && styles.phoneDockKeyFocused
      ]}
    />
  )
}

export function PhoneDockSection({
  title,
  pinned = false,
  children
}: {
  title: string | null
  pinned?: boolean
  children: ReactNode
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  return (
    <View style={pinned && styles.phoneDockShortcuts}>
      {title ? (
        <Text
          style={styles.phoneDockHeading}
          allowFontScaling={false}
          numberOfLines={1}
          accessibilityRole="header"
        >
          {title}
        </Text>
      ) : null}
      <View style={styles.phoneDockGrid}>{children}</View>
    </View>
  )
}

// A tap on the page can focus a button too; ring only what the browser would ring.
function focusVisible(target: unknown): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) {
    return true
  }
  try {
    return target.matches(':focus-visible')
  } catch {
    return true
  }
}

/** One of the terminal's actions below the open keys; `checked` makes it a switch. */
export function PhoneDockAction({
  touch,
  id,
  Icon,
  text,
  width,
  disabled,
  checked,
  onPress
}: {
  touch: KeyRowTouch
  id: string
  Icon: LucideIcon
  text: string
  width: number
  disabled: boolean
  checked?: boolean
  onPress: () => void
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  return (
    <PhoneDockKey
      style={({ pressed }) => [
        styles.key,
        styles.phoneDockKey,
        { width },
        pressed && styles.keyPressed,
        disabled && styles.disabled
      ]}
      disabled={disabled}
      onPressIn={() => touch.arm(id)}
      onPress={(event) => touch.fire(id, event, onPress)}
      accessibilityRole={checked === undefined ? 'button' : 'switch'}
      accessibilityLabel={text}
      aria-checked={checked}
    >
      <Icon size={16} color={colors.textPrimary} />
      <Text style={styles.phoneBarLabel}>{text}</Text>
      {checked ? <Check size={14} color={colors.textPrimary} strokeWidth={2.4} /> : null}
    </PhoneDockKey>
  )
}
