import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { hostOs } from '../host-os'
import { useKeyboardOcclusion } from './keyboard-occlusion'

// Android measures the keyboard from the navigation bar, so bars placed from the window's bottom edge add it back.
export function useWindowBottomKeyboardHeight(): number {
  const keyboardHeight = useKeyboardOcclusion()
  const insets = useSafeAreaInsets()
  return keyboardHeight > 0 && hostOs() === 'android'
    ? keyboardHeight + insets.bottom
    : keyboardHeight
}
