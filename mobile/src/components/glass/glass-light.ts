import type { MobileColorScheme } from '../../theme/mobile-theme'

// Light catches the top and bottom edges and dies out around the ends; a full ring reads as an outline.
export const GLASS_RIM: Record<MobileColorScheme, string> = {
  dark: 'inset 0 0.5px 0.5px rgba(255, 255, 255, 0.26), inset 0 -0.5px 0.5px rgba(255, 255, 255, 0.24), inset 0 6px 6px -5px rgba(255, 255, 255, 0.07), inset 0 -6px 6px -5px rgba(255, 255, 255, 0.07)',
  light: 'inset 0 0.5px 0.5px rgba(255, 255, 255, 1), 0 0 0 0.5px rgba(0, 0, 0, 0.06)'
}

export const BAR_DROP: Record<MobileColorScheme, string> = {
  dark: '0 0 0 transparent',
  light: '0 2px 10px rgba(0, 0, 0, 0.06)'
}

export const CONTROL_DROP: Record<MobileColorScheme, string> = {
  dark: '0 2px 12px rgba(0, 0, 0, 0.24)',
  light: '0 2px 12px rgba(0, 0, 0, 0.06)'
}
