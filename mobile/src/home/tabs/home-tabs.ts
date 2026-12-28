import { Easing } from 'react-native-reanimated'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
export { HOME_TABS, type HomeBarItemId, type HomeTabId } from './home-tab-order'

/** The app's strong ease-out, as Reanimated's easing. */
export const HOME_EASE_OUT = Easing.bezier(...EASE_OUT)
