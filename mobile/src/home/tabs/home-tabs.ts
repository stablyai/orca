import { Easing } from 'react-native-reanimated'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'

/** Tabs with their own slot in the bar; the rest open from its More menu. */
export const HOME_BAR_TABS = ['feed', 'bots', 'agents', 'usage'] as const
export type HomeBarTabId = (typeof HOME_BAR_TABS)[number]

export const HOME_TABS = [...HOME_BAR_TABS, 'automations', 'activity'] as const
export type HomeTabId = (typeof HOME_TABS)[number]

export function isHomeTabId(value: unknown): value is HomeTabId {
  return HOME_TABS.some((tab) => tab === value)
}

/** M0's strong ease-out, as Reanimated's easing. */
export const HOME_EASE_OUT = Easing.bezier(...EASE_OUT)
