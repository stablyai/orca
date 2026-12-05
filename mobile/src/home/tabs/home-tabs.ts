import { Easing } from 'react-native-reanimated'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'

export type HomeTabId = 'feed' | 'bots' | 'agents' | 'workspaces' | 'usage' | 'automations'

export const HOME_TABS: readonly HomeTabId[] = [
  'feed',
  'bots',
  'agents',
  'workspaces',
  'usage',
  'automations'
]

/** M0's strong ease-out, as Reanimated's easing. */
export const HOME_EASE_OUT = Easing.bezier(...EASE_OUT)
