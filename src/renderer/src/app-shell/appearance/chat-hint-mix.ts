import { browserColorProbe, paintedThemeColors, type ColorProbe } from './plugin-theme-tokens'
import { contrastRatio, mix, over, type Rgba } from '../../../../shared/color/rgba-contrast'

export const CHAT_HINT_MIX_TOKEN = '--chat-hint-mix'
// Keep in sync with --chat-hint-mix in main.css, which these searches reproduce for Orca's own colors.
const CHAT_HINT_MIX = { light: 72, dark: 67 } as const
// Keep in sync with --chat-composer-mix in main.css.
const COMPOSER_MIX = { light: 0, dark: 4 } as const
/** Keep in sync with --chat-canvas-mix in main.css (Match Terminal interface zeros this). */
export const CHAT_CANVAS_MIX = { light: 0, dark: 5 } as const
// Keep in sync with --chat-faint-mix in main.css; a chat's own appearance paints these too.
export const CHAT_FAINT_MIX = { light: 100, dark: 83 } as const
/** How much of the terminal's foreground a terminal-colored chat's muted text mixes into its canvas. */
export const TERMINAL_CHAT_MUTED_MIX = 62
/** Starting mix for a terminal chat focus ring (matches `--chat-focus-ring` in main.css). */
export const TERMINAL_CHAT_FOCUS_RING_BASE_MIX = 50
// Why 3:1: paler than faint text, so the idle hint recedes, yet still legible on the composer.
const HINT_CONTRAST = 3
/**
 * Non-text UI focus rings (native-chat styleguide / #71821). Slightly above 3:1 so Tailwind's
 * oklab `bg-foreground/5` focus-within composite on the Other row still clears after browser paint
 * (a bare 3.0 color-mix model can land ~2.96:1 on Solarized Light).
 */
const FOCUS_RING_CONTRAST = 3.05

// Why round: the browser paints 8-bit channels, which can drop a just-passing mix under 3:1.
const painted = ([r, g, b, a]: Rgba): Rgba => [Math.round(r), Math.round(g), Math.round(b), a]

/**
 * How much faint text the composer's idle hint mixes into the chat canvas: the palest share that
 * keeps 3:1 on the composer, or faint text itself on a palette whose faint text is already lower.
 */
function chatHintMixOver(
  faint: Rgba,
  canvas: Rgba,
  foreground: Rgba,
  base: 'light' | 'dark'
): number {
  if (faint[3] < 1 || canvas[3] < 1 || foreground[3] < 1) {
    return CHAT_HINT_MIX[base]
  }
  const composer = painted(mix(foreground, canvas, COMPOSER_MIX[base]))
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
  const foreground = effective('--foreground')
  return faint && canvas && foreground
    ? chatHintMixOver(faint, canvas, foreground, base)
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
  if (!foreground || !canvas) {
    return CHAT_HINT_MIX[chatBase]
  }
  const muted = mix(foreground, canvas, TERMINAL_CHAT_MUTED_MIX)
  const faint = mix(muted, canvas, CHAT_FAINT_MIX[chatBase])
  const mixed = chatHintMixOver(faint, canvas, foreground, chatBase)
  if (probe === browserColorProbe) {
    lastTerminalMix = { key, mix: mixed }
  }
  return mixed
}

let lastTerminalFocusRingMix: { key: string; mix: number } | null = null

/**
 * Open-question block fill under compact dictation (`BotItemQuickReplyRows`
 * `bg-foreground/[0.035]` / `dark:bg-foreground/[0.04]`). A mix that only clears 3:1 on the
 * composer can fall short on this slightly tinted surface (Solarized Light).
 */
const OPEN_QUESTION_FOREGROUND_TINT = { light: 0.035, dark: 0.04 } as const
/** Other-row `focus-within:bg-foreground/5` over that block while compact dictation is focused. */
const OPEN_QUESTION_FOCUS_WITHIN_TINT = 0.05

/**
 * How much terminal foreground the chat focus ring mixes into the canvas so an opaque ring
 * keeps ≥3.05:1 on the composer, the open-question block, and that block under focus-within
 * (Solarized Light needs ~88%; the fixed 44%/50% mixes fall short). `canvasMixPercent` is the
 * painted `--chat-canvas-mix` lift (dark app themes keep 5%).
 */
export function terminalChatFocusRingMix(
  colors: { foreground: string; background: string },
  chatBase: 'light' | 'dark',
  probe: ColorProbe = browserColorProbe,
  canvasMixPercent = 0
): number {
  const key = `${colors.foreground}|${colors.background}|${chatBase}|focus-ring|${canvasMixPercent}`
  if (lastTerminalFocusRingMix?.key === key && probe === browserColorProbe) {
    return lastTerminalFocusRingMix.mix
  }
  const foreground = probe(colors.foreground)
  const background = probe(colors.background)
  if (!foreground || !background || foreground[3] < 1 || background[3] < 1) {
    return TERMINAL_CHAT_FOCUS_RING_BASE_MIX
  }
  // Match the CSS canvas snap, which rounds ties down.
  const [r, g, b, a] = mix(foreground, background, canvasMixPercent)
  const canvas = painted([r - 0.01, g - 0.01, b - 0.01, a])
  const composer = painted(mix(foreground, canvas, COMPOSER_MIX[chatBase]))
  const openQuestion = painted(
    over(
      [foreground[0], foreground[1], foreground[2], OPEN_QUESTION_FOREGROUND_TINT[chatBase]],
      canvas
    )
  )
  const openQuestionFocused = painted(
    over(
      [foreground[0], foreground[1], foreground[2], OPEN_QUESTION_FOCUS_WITHIN_TINT],
      openQuestion
    )
  )
  for (let percent = TERMINAL_CHAT_FOCUS_RING_BASE_MIX; percent <= 100; percent++) {
    const ring = painted(mix(foreground, canvas, percent))
    if (
      contrastRatio(ring, composer) >= FOCUS_RING_CONTRAST &&
      contrastRatio(ring, openQuestion) >= FOCUS_RING_CONTRAST &&
      contrastRatio(ring, openQuestionFocused) >= FOCUS_RING_CONTRAST
    ) {
      if (probe === browserColorProbe) {
        lastTerminalFocusRingMix = { key, mix: percent }
      }
      return percent
    }
  }
  if (probe === browserColorProbe) {
    lastTerminalFocusRingMix = { key, mix: 100 }
  }
  return 100
}
