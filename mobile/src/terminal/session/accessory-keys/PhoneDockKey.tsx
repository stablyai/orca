import { useState } from 'react'
import { Pressable, type PressableProps } from 'react-native'
import { useThemedStyles } from '../../../theme/themed-styles'
import { terminalDockStylesSheet } from './terminal-dock-styles'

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
