import { Platform, type ViewStyle } from 'react-native'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { BAR_DROP, CONTROL_DROP, GLASS_RIM } from './glass-light'

/**
 * What floats: `bar` a header's buttons; `track` a switcher set into the page, lit like glass without a blur; `control` a bar, field or round button; `composer` the chat box; `menu` and `sheet`
 * hold text; `docked` is a menu in a clipped box, so it casts no shadow.
 */
export type GlassKind = 'bar' | 'control' | 'track' | 'composer' | 'menu' | 'docked' | 'sheet'

/** Whether surfaces blur what is behind them. Only pages can; the app's own screens draw them solid. */
export const GLASS_ON: boolean = false

/** Whether bars and controls carry the light on their edges. Android's inner shadows can stall Home's first frame. */
export const GLASS_EDGE_LIT: boolean = Platform.OS === 'ios'

/** Light on the edge of a filled glass button, over its own colour; nothing where surfaces are solid. */
export function glassFillEdge(_scheme: MobileColorScheme): ViewStyle {
  return {}
}

/** The look of a floating surface: `solid` where nothing blurs, else the glass (glass-surface.web.ts). */
export function glassSurface(
  kind: GlassKind,
  scheme: MobileColorScheme,
  solid: ViewStyle
): ViewStyle {
  if (!GLASS_EDGE_LIT || (kind !== 'bar' && kind !== 'control')) {
    return solid
  }
  const drop = kind === 'bar' ? BAR_DROP : CONTROL_DROP
  return { ...solid, borderWidth: 0, boxShadow: `${drop[scheme]}, ${GLASS_RIM[scheme]}` }
}
