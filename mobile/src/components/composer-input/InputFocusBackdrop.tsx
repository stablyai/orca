import type { RefObject } from 'react'
import { Pressable, StyleSheet, type TextInputInstance } from 'react-native'

/** Fills its parent under an input, so a tap on the empty space around the input focuses it. */
export function InputFocusBackdrop({
  inputRef
}: {
  inputRef: RefObject<TextInputInstance | null>
}): React.JSX.Element {
  return (
    <Pressable
      accessible={false}
      focusable={false}
      tabIndex={-1}
      onPress={() => inputRef.current?.focus()}
      style={StyleSheet.absoluteFill}
    />
  )
}
