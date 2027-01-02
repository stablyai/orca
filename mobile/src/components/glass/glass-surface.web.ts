import type { ViewStyle } from 'react-native'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { BAR_DROP, CONTROL_DROP, GLASS_RIM } from './glass-light'
import type { GlassKind } from './glass-surface'

export type { GlassKind } from './glass-surface'

// A phone this small drops frames blurring a moving list, so it keeps the solid surfaces.
const MIN_DEVICE_MEMORY_GB = 4

function canBlur(): boolean {
  if (typeof CSS === 'undefined' || typeof matchMedia === 'undefined') {
    return false
  }
  const memory =
    'deviceMemory' in navigator && typeof navigator.deviceMemory === 'number'
      ? navigator.deviceMemory
      : MIN_DEVICE_MEMORY_GB
  return (
    memory >= MIN_DEVICE_MEMORY_GB &&
    (CSS.supports('backdrop-filter', 'blur(1px)') ||
      CSS.supports('-webkit-backdrop-filter', 'blur(1px)')) &&
    !matchMedia('(prefers-reduced-transparency: reduce)').matches &&
    // Set by the iOS app, whose WebKit doesn't know that query.
    Reflect.get(globalThis, '__orcaReduceTransparency') !== true
  )
}

export const GLASS_ON: boolean = canBlur()

export const GLASS_EDGE_LIT: boolean = GLASS_ON

const BLUR_PX: Record<GlassKind, number> = {
  track: 0,
  // A header blurs the rows passing under it itself, and a page can hold many of these.
  bar: 0,
  // Apple's bars let a row's shape through; they dim it more than they blur it.
  control: 8,
  composer: 8,
  menu: 28,
  docked: 28,
  sheet: 34
}

// Text sits on menus and sheets, so they let less through than a bar of icons.
const FILL: Record<MobileColorScheme, Record<GlassKind, string>> = {
  dark: {
    track: 'rgba(118, 118, 128, 0.24)',
    bar: 'rgba(255, 255, 255, 0.13)',
    control: 'rgba(37, 37, 38, 0.86)',
    composer: 'rgba(37, 37, 38, 0.86)',
    menu: 'rgba(40, 40, 42, 0.66)',
    docked: 'rgba(40, 40, 42, 0.66)',
    sheet: 'rgba(26, 26, 28, 0.76)'
  },
  light: {
    track: 'rgba(255, 255, 255, 0.72)',
    bar: 'rgba(255, 255, 255, 0.9)',
    control: 'rgba(255, 255, 255, 0.86)',
    composer: 'rgba(255, 255, 255, 0.86)',
    menu: 'rgba(255, 255, 255, 0.7)',
    docked: 'rgba(255, 255, 255, 0.7)',
    sheet: 'rgba(246, 246, 248, 0.86)'
  }
}

const RIM_ON_FILL: Record<MobileColorScheme, string> = {
  dark: 'inset 0 0.5px 0.5px rgba(255, 255, 255, 0.5), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14)',
  light: 'inset 0 0.5px 0.5px rgba(255, 255, 255, 0.4), inset 0 0 0 0.5px rgba(255, 255, 255, 0.12)'
}

// The composer sits in a scroll box ending 8 px below it, which cuts off a wider shadow.
const DROP: Record<MobileColorScheme, Record<GlassKind, string>> = {
  dark: {
    track: '0 0 0 transparent',
    bar: BAR_DROP.dark,
    control: CONTROL_DROP.dark,
    composer: '0 1px 8px rgba(0, 0, 0, 0.36)',
    menu: '0 12px 40px rgba(0, 0, 0, 0.46)',
    docked: '0 0 0 transparent',
    sheet: '0 -4px 24px rgba(0, 0, 0, 0.28)'
  },
  light: {
    track: '0 2px 8px rgba(0, 0, 0, 0.05)',
    bar: BAR_DROP.light,
    control: CONTROL_DROP.light,
    composer: '0 1px 8px rgba(0, 0, 0, 0.1)',
    menu: '0 12px 36px rgba(0, 0, 0, 0.18)',
    docked: 'inset 0 0 0 1px rgba(0, 0, 0, 0.1)',
    sheet: '0 -4px 24px rgba(0, 0, 0, 0.12)'
  }
}

export function glassFillEdge(scheme: MobileColorScheme): ViewStyle {
  return GLASS_ON ? { boxShadow: RIM_ON_FILL[scheme] } : {}
}

/**
 * Glass over whatever scrolls behind. An ancestor fading below full opacity hides the blur, so a
 * surface that fades must fade itself, not a wrapper.
 */
export function glassSurface(
  kind: GlassKind,
  scheme: MobileColorScheme,
  solid: ViewStyle
): ViewStyle {
  if (!GLASS_ON) {
    return solid
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes backdropFilter through as CSS, prefixed for WebKit; ViewStyle doesn't name it.
  return {
    backgroundColor: FILL[scheme][kind],
    ...(BLUR_PX[kind] > 0 && { backdropFilter: `blur(${BLUR_PX[kind]}px) saturate(1.8)` }),
    borderWidth: 0,
    boxShadow: `${DROP[scheme][kind]}, ${GLASS_RIM[scheme]}`
  } as ViewStyle
}
