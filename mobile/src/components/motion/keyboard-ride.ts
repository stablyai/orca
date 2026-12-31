import type { RefObject } from 'react'
import type { HostInstance, ViewStyle } from 'react-native'

export type KeyboardRideRest = {
  /** Room under the column's box: over the keyboard while it is up, else `floor`. */
  pad: number
  floor: number
  /** Room its parent already keeps under the column. */
  below?: number
  /** Whether the transcript is held at its end; without it, whether it is scrolled there. */
  isFollowing?: () => boolean
}

/** Keeps a column's box over the keyboard; on the page its sibling moves it there with the keys. */
export function useKeyboardRide(
  _column: RefObject<HostInstance | null>,
  { pad }: KeyboardRideRest
): ViewStyle {
  return { paddingBottom: pad }
}
