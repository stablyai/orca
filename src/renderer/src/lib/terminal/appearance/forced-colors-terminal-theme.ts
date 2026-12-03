import type { ITheme } from '@xterm/xterm'

/** OS system colors (hex) read while forced colors are active. */
export type ForcedColorsPalette = {
  dark: boolean
  canvas: string
  canvasText: string
  highlight: string
  highlightText: string
}

// Why 7: WCAG AAA, so ANSI colors kept from the theme stay readable on the OS canvas.
export const FORCED_COLORS_MINIMUM_CONTRAST_RATIO = 7

/** Paints the terminal's surface, text, cursor and selection with the OS colors; ANSI stays. */
export function withForcedColors(theme: ITheme | null, palette: ForcedColorsPalette): ITheme {
  return {
    ...theme,
    background: palette.canvas,
    foreground: palette.canvasText,
    cursor: palette.canvasText,
    cursorAccent: palette.canvas,
    selectionBackground: palette.highlight,
    selectionForeground: palette.highlightText,
    selectionInactiveBackground: palette.highlight
  }
}
