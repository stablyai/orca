import { useCallback, useRef, useState } from 'react'
import type { HostInstance, LayoutChangeEvent } from 'react-native'
import { useKeyboardFollow } from '../../../../components/motion/keyboard-follow'
import { useWindowBottomKeyboardHeight } from '../../../../platform/keyboard/use-window-bottom-keyboard-height'
import { spacing } from '../../../../theme/mobile-theme'

/**
 * The comment bar at a screen's foot rides the keyboard over the list, whose end then clears it. While
 * a field in the list has the keyboard, the bar stays down and the list makes room instead.
 */
export function useCommentBarDock(bottomInset: number) {
  const bar = useRef<HostInstance | null>(null)
  const paddingBottom = Math.max(bottomInset, spacing.md)
  const keyboardHeight = useWindowBottomKeyboardHeight(bottomInset, bar)
  const lift = keyboardHeight > 0 ? keyboardHeight - paddingBottom + spacing.sm : 0
  const follow = useKeyboardFollow(lift)
  const listRef = useRef<HostInstance>(null)
  const [barHeight, setBarHeight] = useState(0)
  // It can go while the list stays, as when only a failed edit had put it there.
  const barRef = useCallback((node: HostInstance | null) => {
    bar.current = node
    if (node === null) {
      setBarHeight(0)
    }
  }, [])
  const listKeyboard = useWindowBottomKeyboardHeight(bottomInset, listRef)
  return {
    barRef,
    onBarLayout: ({ nativeEvent }: LayoutChangeEvent) => setBarHeight(nativeEvent.layout.height),
    listOver: { columnRef: listRef, pad: Math.max(0, listKeyboard - barHeight), below: barHeight },
    barStyle: [{ paddingBottom }, follow],
    listEnd: { paddingBottom: spacing.lg + lift }
  }
}
