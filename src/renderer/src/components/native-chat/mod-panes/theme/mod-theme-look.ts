import { isPlainRecord } from '#shared/validation/plain-record'
import type { CSSProperties } from 'react'
import { contrastRatio, over, rgbaToHex, type Rgba } from '#shared/color/rgba-contrast'
import { finite } from '#shared/agent-session/mod-panes/tree/mod-pane-tree-props'
import type { NativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { chatSchemeMixes, chatSurfaceColors } from '../../appearance/native-chat-surface-colors'
import { leastContrast, modThemeCss, readModThemeColor } from './mod-theme-color'
import { readModThemeFill } from './mod-theme-fill'
import {
  plainModThemePalette,
  readModThemeColors,
  type ModThemeMode,
  type ModThemePalette
} from './mod-theme-palette'
import { modThemeStyleSheet } from './mod-theme-rules'

export type ModThemeVeil = { background: string; blur: number }

/** A mod's theme as one chat draws it. */
export type ModThemeLook = {
  mode: ModThemeMode
  /** The app's appearance with the theme's colors over it. */
  appearance: NativeChatAppearanceStyle
  /** The tokens the theme took over, for the parts that keep the app's look. */
  painted: readonly string[]
  /** The values those parts use that the app's own sheet does not hold for this mode. */
  plain: CSSProperties
  /** A still ground behind the conversation. */
  ground: CSSProperties | null
  /** The theme names a moving scene, which a mod draws. */
  hasScene: boolean
  /** What keeps words readable over the ground or scene. */
  veil: ModThemeVeil | null
  sheet: string
}

const GLASS = { blur: 16, opacity: 0.6 }
const READABLE = 4.5
const VEILED_TEXT = [
  ['text-primary', READABLE],
  ['text-muted', 3]
] as const
const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]

function paint(palette: ModThemePalette, messages: ReadonlySet<string>): Record<string, string> {
  const css = (name: string): string => {
    const color = palette.colorOf(name)
    return color ? modThemeCss(color) : 'initial'
  }
  const hex = (name: string): string => rgbaToHex(palette.colorOf(name) ?? [0, 0, 0, 1])
  const bubble = messages.has('bg-user-message') ? palette.colorOf('bg-user-message') : null
  const readsOnBubble =
    bubble !== null &&
    leastContrast(
      palette.colorOf('text-primary') ?? BLACK,
      [bubble],
      palette.colorOf('surface-0') ?? BLACK
    ) >= READABLE
  return {
    ...chatSurfaceColors(
      { background: hex('surface-0'), foreground: hex('text-primary') },
      palette.mode
    ),
    ...chatSchemeMixes(palette.mode === 'light'),
    '--chat-source-muted-foreground': css('text-muted'),
    '--chat-muted-foreground': css('text-muted'),
    '--chat-user-message': css(readsOnBubble ? 'bg-user-message' : 'surface-2'),
    '--chat-composer-base': css('surface-1'),
    '--card': css('surface-1'),
    '--muted': css('surface-1'),
    '--popover': css('surface-3'),
    '--border': css('border'),
    '--input': css('border-strong'),
    '--text-link': css('text-accent'),
    '--diff-added': css('text-success'),
    '--diff-removed': css('text-danger'),
    '--status-warning': css('text-warning')
  }
}

function readGround(
  backdrop: Record<string, unknown>,
  palette: ModThemePalette
): { style: CSSProperties; colors: Rgba[] } | null {
  const color = readModThemeColor(backdrop.color, palette)
  if (color) {
    return { style: { backgroundColor: modThemeCss(color) }, colors: [color] }
  }
  const fill = readModThemeFill(backdrop, palette)
  return (
    fill && {
      style: {
        backgroundImage: fill.image,
        backgroundSize: fill.size,
        backgroundRepeat: fill.repeat
      },
      colors: fill.colors
    }
  )
}

/** A veil dense enough that words read on it over any of `behind`. */
function readVeil(glass: unknown, palette: ModThemePalette, behind: readonly Rgba[]): ModThemeVeil {
  const given = isPlainRecord(glass) ? glass : {}
  const surface = palette.colorOf('surface-0') ?? BLACK
  let tint = readModThemeColor(given.tint, palette) ?? surface
  const veil = (opacity: number): Rgba => [tint[0], tint[1], tint[2], opacity]
  const reads = (opacity: number): boolean =>
    VEILED_TEXT.every(([name, minimum]) => {
      const ink = palette.colorOf(name)
      return (
        ink !== null &&
        behind.every((color) => contrastRatio(ink, over(veil(opacity), color)) >= minimum)
      )
    })
  let opacity = finite(given.opacity, 0, 1) ?? GLASS.opacity
  while (opacity < 1 && !reads(opacity)) {
    opacity = Math.min(1, opacity + 0.05)
  }
  // No amount of this tint is readable; the palette's own surface is.
  if (!reads(opacity)) {
    tint = surface
  }
  return {
    background: modThemeCss(veil(opacity)),
    blur: glass === false ? 0 : (finite(given.blur, 0, 64) ?? GLASS.blur)
  }
}

/** Reads the props Claude Code answers for `Theme`; null when they change nothing Orca draws. */
export function readModThemeLook(
  theme: Record<string, unknown>,
  { scene, style }: { scene: Record<string, unknown> | null; style: unknown },
  {
    appearance,
    appMode,
    scope
  }: {
    appearance: NativeChatAppearanceStyle
    appMode: ModThemeMode
    scope: string
  }
): ModThemeLook | null {
  const { palette, paints, messages } = readModThemeColors(theme, appMode)
  const canvas = palette.colorOf('surface-0')
  const ink = palette.colorOf('text-primary')
  if (!canvas || !ink) {
    return null
  }
  const backdrop = isPlainRecord(theme.backdrop) ? theme.backdrop : {}
  const hasScene = scene !== null
  const ground = hasScene ? null : readGround(backdrop, palette)
  const colors = paints ? paint(palette, messages) : {}
  const readsBare =
    ground?.colors.every((color) => contrastRatio(ink, over(color, canvas)) >= READABLE) === true
  const sheet = modThemeStyleSheet(
    style,
    { palette, canvas, open: hasScene || ground !== null },
    messages,
    scope
  )
  if (!paints && !hasScene && ground === null && sheet === '') {
    return null
  }
  return {
    mode: palette.mode,
    appearance: paints
      ? { ...appearance, ...colors, colorScheme: palette.mode, color: 'var(--foreground)' }
      : appearance,
    painted: Object.keys(colors),
    // In the mode the app is not in, its look is the neutral one Orca has for that mode.
    plain:
      palette.mode === appMode ? appearance : paint(plainModThemePalette(palette.mode), new Set()),
    ground: ground?.style ?? null,
    hasScene,
    veil:
      hasScene || (ground && !readsBare)
        ? readVeil(
            scene?.glass,
            palette,
            ground ? ground.colors.map((color) => over(color, canvas)) : [BLACK, WHITE]
          )
        : null,
    sheet
  }
}
