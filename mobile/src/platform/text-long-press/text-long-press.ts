import type { TextProps } from 'react-native'

/** Press props for an inline text span that also answers a long press. */
export function textLongPressProps(
  onPress: () => void,
  onLongPress: (() => void) | undefined
): Pick<TextProps, 'onPress' | 'onLongPress'> {
  return onLongPress ? { onPress, onLongPress } : { onPress }
}
