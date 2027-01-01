import type { RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { useKeyboardOcclusion } from './keyboard-occlusion'

/** The keyboard's height for what is docked in `_column`; the page's sibling leaves out a keyboard typing elsewhere. */
export function useOwnKeyboardOcclusion(
  _column?: RefObject<HostInstance | null>,
  _ridesInside = false
): number {
  return useKeyboardOcclusion()
}
