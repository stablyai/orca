import { useRef } from 'react'
import type { HostInstance } from 'react-native'
import { useKeyboardFollow } from '../../../../components/motion/keyboard-follow'
import { useWindowBottomKeyboardHeight } from '../../../../platform/keyboard/use-window-bottom-keyboard-height'
import { spacing } from '../../../../theme/mobile-theme'

/** The comment bar at a screen's foot rides the keyboard over the list, whose end then clears it. */
export function useCommentBarDock(bottomInset: number) {
  const barRef = useRef<HostInstance>(null)
  const paddingBottom = Math.max(bottomInset, spacing.md)
  const keyboardHeight = useWindowBottomKeyboardHeight(bottomInset, barRef)
  const lift = keyboardHeight > 0 ? keyboardHeight - paddingBottom + spacing.sm : 0
  const follow = useKeyboardFollow(lift)
  return {
    barRef,
    barStyle: [{ paddingBottom }, follow],
    listEnd: { paddingBottom: spacing.lg + lift }
  }
}
