import { hostOs } from '../host-os'
import { useKeyboardOcclusion } from './keyboard-occlusion'

// Android measures the keyboard from the navigation bar, so add back the inset the caller's container still spans.
export function useWindowBottomKeyboardHeight(bottomInset: number): number {
  const keyboardHeight = useKeyboardOcclusion()
  return keyboardHeight > 0 && hostOs() === 'android'
    ? keyboardHeight + bottomInset
    : keyboardHeight
}
