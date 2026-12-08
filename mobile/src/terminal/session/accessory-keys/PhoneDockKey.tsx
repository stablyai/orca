import { useState, type ComponentProps } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import { Pressable } from '../../../ui/primitives'
import { radii } from '../../../ui/theme/tokens'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

export type PhoneDockKeyProps = Omit<ComponentProps<typeof Pressable>, 'style'> & {
  style?: StyleProp<ViewStyle>
}

/** A full-size key that rings itself (Paper's 2 pt brand-ring focus) while the keyboard or assistive tech has it. */
export function PhoneDockKey({ style, onFocus, onBlur, ...props }: PhoneDockKeyProps) {
  const colors = useUiColors()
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
      style={[
        style,
        // The ring follows the key cap's radius-md corner.
        focused && {
          borderRadius: radii.md,
          outlineColor: colors.brandRing,
          outlineStyle: 'solid',
          outlineWidth: 2,
          outlineOffset: -2
        }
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
