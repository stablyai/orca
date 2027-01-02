import { browserColorProbe, paintedThemeColors, type ColorProbe } from './plugin-theme-tokens'
import { contrastRatio, mix, over, type Rgba } from '#shared/color/rgba-contrast'

export const CHAT_HINT_MIX_TOKEN = '--chat-hint-mix'
// Keep in sync with --chat-hint-mix in main.css, which these searches reproduce for Orca's own colors.
const CHAT_HINT_MIX = { light: 72, dark: 73 } as const
// Keep in sync with --chat-composer-mix in main.css.
const COMPOSER_MIX = { light: 0, dark: 8 } as const
// Keep in sync with --chat-faint-mix in main.css; a chat's own appearance paints these too.
export const CHAT_FAINT_MIX = { light: 100, dark: 83 } as const
/** How much of the terminal's foreground a terminal-colored chat's muted text mixes into its canvas. */
export const TERMINAL_CHAT_MUTED_MIX = 62
// Why 3:1: paler than faint text, so the idle hint recedes, yet still legible on the composer.
const HINT_CONTRAST = 3

// Why round: the browser paints 8-bit channels, which can drop a just-passing mix under 3:1.
const painted = ([r, g, b, a]: Rgba): Rgba => [Math.round(r), Math.round(g), Math.round(b), a]

/**
 * How much faint text the composer's idle hint mixes into the chat canvas: the palest share that
 * keeps 3:1 on the composer, or faint text itself on a palette whose faint text is already lower.
 */
function chatHintMixOver(
  faint: Rgba,
  canvas: Rgba,
  composerSurface: Rgba,
  base: 'light' | 'dark'
): number {
  if (faint[3] < 1 || canvas[3] < 1) {
    return CHAT_HINT_MIX[base]
  }
  const composer = painted(composerSurface[3] < 1 ? over(composerSurface, canvas) : composerSurface)
  for (let percent = 0; percent < 100; percent++) {
    if (contrastRatio(painted(mix(faint, canvas, percent)), composer) >= HINT_CONTRAST) {
      return percent
    }
  }
  return 100
}

/** chatHintMixOver for a theme's tokens, which already passed safePluginThemeTokens. */
export function chatHintMix(
  tokens: Readonly<Record<string, string>>,
  base: 'light' | 'dark',
  builtIns: Readonly<Record<string, string>>,
  probe: ColorProbe
): number {
  const effective = paintedThemeColors(tokens, base, builtIns, probe)
  const faint = effective('--chat-muted-foreground')
  const canvas = effective('--chat-canvas')
  const composer = effective('--chat-composer')
  return faint && canvas && composer
    ? chatHintMixOver(faint, canvas, composer, base)
    : CHAT_HINT_MIX[base]
}

let lastTerminalMix: { key: string; mix: number } | null = null

/** chatHintMixOver for a chat painted in the terminal's colors and scheme. */
export function terminalChatHintMix(
  colors: { foreground: string; background: string },
  chatBase: 'light' | 'dark',
  probe: ColorProbe = browserColorProbe
): number {
  // Why cache: every pane recomputes its chat style per width bucket while resizing.
  const key = `${colors.foreground}|${colors.background}|${chatBase}`
  if (lastTerminalMix?.key === key && probe === browserColorProbe) {
    return lastTerminalMix.mix
  }
  const foreground = probe(colors.foreground)
  const canvas = probe(colors.background)
  if (!foreground || !canvas || foreground[3] < 1) {
    return CHAT_HINT_MIX[chatBase]
  }
  const muted = mix(foreground, canvas, TERMINAL_CHAT_MUTED_MIX)
  const faint = mix(muted, canvas, CHAT_FAINT_MIX[chatBase])
  const composer = mix(foreground, canvas, COMPOSER_MIX[chatBase])
  const mixed = chatHintMixOver(faint, canvas, composer, chatBase)
  if (probe === browserColorProbe) {
    lastTerminalMix = { key, mix: mixed }
  }
  return mixed
}
