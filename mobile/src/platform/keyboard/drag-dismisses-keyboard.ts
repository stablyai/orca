import type { ScrollViewProps } from 'react-native'

/** Spread on a list that puts the keyboard away when it is dragged; `onDrag` hears the same drag. */
export function dragDismissesKeyboard(
  onDrag?: () => void
): Pick<ScrollViewProps, 'keyboardDismissMode' | 'onScrollBeginDrag'> {
  // An undefined handler would undo the one a list already has.
  return { keyboardDismissMode: 'on-drag', ...(onDrag ? { onScrollBeginDrag: onDrag } : {}) }
}
