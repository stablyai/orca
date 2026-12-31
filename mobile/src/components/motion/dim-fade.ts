import type { ViewStyle } from 'react-native'
import { cssTransition } from './css-transition'
import { MOTION_ROLES } from './motion-roles'
import { EASE_OUT } from './sheet-motion-values'

/** On a control's disabled style: it fades as it stops working and lights up the moment it works again. */
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes these CSS strings through; React Native ignores them and dims at once.
export const DIM_FADE = cssTransition(
  ['opacity'],
  MOTION_ROLES.contentSwap.crossfadeMs,
  EASE_OUT
) as ViewStyle
