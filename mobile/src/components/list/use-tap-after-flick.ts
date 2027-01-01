import type { ViewProps } from 'react-native'

/** The app gets every tap itself; only a page in Chrome loses some. */
export function useTapAfterFlick(
  onPress: () => void,
  _disabled: boolean
): {
  onPress: () => void
  onPointerUp?: ViewProps['onPointerUp']
} {
  return { onPress }
}
