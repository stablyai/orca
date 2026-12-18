import type { RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'

// A held row stops its ScrollView scrolling; RN Web refs lack setNativeProps and need DOM scroll locking.
export function setDragReorderScrollEnabled(
  ref: RefObject<ScrollViewInstance | null>,
  enabled: boolean
): void {
  ref.current?.setNativeProps({ scrollEnabled: enabled })
}

export function attachDragReorderTouchScrollLock(
  _ref: RefObject<HostInstance | null>,
  _isDragging: () => boolean
): () => void {
  return () => {}
}
