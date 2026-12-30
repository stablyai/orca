import { Easing } from 'react-native-reanimated'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import type { HomeDestinationId } from './home-tab-order'

/** The pages Home itself shows; Tasks and Artifacts open over it. */
export const HOME_TABS = [
  'bots',
  'agents',
  'workspaces',
  'usage',
  'activity',
  'automations'
] as const satisfies readonly HomeDestinationId[]
export type HomeTabId = (typeof HOME_TABS)[number]

const isHomeTab = (id: HomeDestinationId): id is HomeTabId => HOME_TABS.some((tab) => tab === id)

/** Where a launch lands, and where Android Back goes before it leaves the app. */
export const firstHomeTab = (order: readonly HomeDestinationId[]): HomeTabId =>
  order.find(isHomeTab) ?? 'agents'

/** The app's strong ease-out, as Reanimated's easing. */
export const HOME_EASE_OUT = Easing.bezier(...EASE_OUT)
