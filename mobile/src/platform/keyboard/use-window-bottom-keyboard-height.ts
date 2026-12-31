import type { RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { hostOs } from '../host-os'
import { useOwnKeyboardOcclusion } from './own-keyboard'

// Android measures the keyboard from the navigation bar, so add back the inset the caller's container still spans.
// `dock` holds the field it is for; a keyboard typing elsewhere on the page then reads as 0.
export function useWindowBottomKeyboardHeight(
  bottomInset: number,
  dock?: RefObject<HostInstance | null>,
  ridesInside = false
): number {
  const keyboardHeight = useOwnKeyboardOcclusion(dock, ridesInside)
  return keyboardHeight > 0 && hostOs() === 'android'
    ? keyboardHeight + bottomInset
    : keyboardHeight
}
