import type { ViewStyle } from 'react-native'
import type { ReleasedSideInset } from '../../layout/released-side-inset'

/**
 * Computes padding that keeps the session sidebar clear of a released Duo side strip while leaving
 * standard iPhone/iPad/Android screens untouched.
 */
export function sessionSidebarSidePadding(args: {
  releasedSideInset: ReleasedSideInset | null
  docked: boolean
  sidebarPeek: number
}): ViewStyle | null {
  const { releasedSideInset, docked, sidebarPeek } = args
  if (releasedSideInset === null || releasedSideInset.width <= 0) {
    return null
  }
  if (releasedSideInset.side === 'right') {
    return { paddingRight: releasedSideInset.width }
  }
  // On the left side, the undocked card already peeks by sidebarPeek, so only the remainder clears the strip.
  const extraLeft = docked ? 0 : Math.max(0, releasedSideInset.width - sidebarPeek)
  return extraLeft > 0 ? { paddingLeft: extraLeft } : null
}
