import { Easing } from 'react-native-reanimated'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import type { HomeDestinationId } from './home-tab-order'

/** The pages Home itself shows; Tasks and Artifacts open over it. */
export const HOME_TABS = [
  'feed',
  'bots',
  'agents',
  'workspaces',
  'usage',
  'automations',
  'activity'
] as const
export type HomeTabId = (typeof HOME_TABS)[number]

export function isHomeTabId(value: unknown): value is HomeTabId {
  return HOME_TABS.some((tab) => tab === value)
}

/** Feed always leads the bar; the rest take the order the owner picked. */
export type HomeBarItemId = 'feed' | HomeDestinationId

/** The app's strong ease-out, as Reanimated's easing. */
export const HOME_EASE_OUT = Easing.bezier(...EASE_OUT)
