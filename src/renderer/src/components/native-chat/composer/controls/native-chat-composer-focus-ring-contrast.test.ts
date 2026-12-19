import { describe, expect, it } from 'vitest'
import {
  contrastRatio,
  hexToRgb,
  mix,
  over,
  type Rgba
} from '../../../../../../shared/color/rgba-contrast'
import {
  CHAT_CANVAS_MIX,
  TERMINAL_CHAT_FOCUS_RING_BASE_MIX,
  terminalChatFocusRingMix
} from '@/app-shell/appearance/chat-hint-mix'

/** Default light theme `--foreground` / `--background` from main.css. */
const LIGHT_FOREGROUND: Rgba = [10, 10, 10, 1]
const LIGHT_BACKGROUND: Rgba = [255, 255, 255, 1]
/** Default dark theme `--foreground` / `--background` from main.css. */
const DARK_FOREGROUND: Rgba = [240, 240, 240, 1]
const DARK_BACKGROUND: Rgba = [10, 10, 10, 1]
/** Solarized Light terminal palette (`popular-light.ts`). */
const SOLARIZED_LIGHT_FOREGROUND = '#657b83'
const SOLARIZED_LIGHT_BACKGROUND = '#fdf6e3'

const MIN_NON_TEXT_CONTRAST = 3

/** Match chat-hint-mix / browser 8-bit channel rounding. */
const paintedChannels = ([r, g, b, a]: Rgba): Rgba => [
  Math.round(r),
  Math.round(g),
  Math.round(b),
  a
]

/**
 * How a focus ring paints on the composer when the shared Button applies `ring-ring`
 * at the given opacity (Button's default is 50%).
 */
function paintedChatFocusRingContrast(args: {
  foreground: Rgba
  background: Rgba
  canvasMixPercent: number
  composerMixPercent: number
  ringMixPercent: number
  ringOpacity: number
}): number {
  const canvas = paintedChannels(mix(args.foreground, args.background, args.canvasMixPercent))
  const composer = paintedChannels(mix(args.foreground, canvas, args.composerMixPercent))
  const ring = paintedChannels(mix(args.foreground, canvas, args.ringMixPercent))
  const painted = over([ring[0], ring[1], ring[2], args.ringOpacity], composer)
  return contrastRatio(painted, composer)
}

/** Compact dictation sits on `BotItemQuickReplyRows` open-question fill (`bg-foreground/[0.035]`). */
function paintedOpenQuestionFocusRingContrast(args: {
  foreground: Rgba
  background: Rgba
  canvasMixPercent: number
  ringMixPercent: number
  openQuestionTint: number
  /** When set, also apply Other-row `focus-within:bg-foreground/5` over the block. */
  focusWithinTint?: number
}): number {
  const canvas = paintedChannels(mix(args.foreground, args.background, args.canvasMixPercent))
  let surface = paintedChannels(
    over(
      [args.foreground[0], args.foreground[1], args.foreground[2], args.openQuestionTint],
      canvas
    )
  )
  if (args.focusWithinTint !== undefined) {
    surface = paintedChannels(
      over(
        [args.foreground[0], args.foreground[1], args.foreground[2], args.focusWithinTint],
        surface
      )
    )
  }
  const ring = paintedChannels(mix(args.foreground, canvas, args.ringMixPercent))
  return contrastRatio(ring, surface)
}

describe('chat composer focus-ring contrast (#71821)', () => {
  it('keeps at least 3:1 when the ring is opaque, and fails that bar at Button 50% opacity', () => {
    const lightHalf = paintedChatFocusRingContrast({
      foreground: LIGHT_FOREGROUND,
      background: LIGHT_BACKGROUND,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringMixPercent: 50,
      ringOpacity: 0.5
    })
    const lightFull = paintedChatFocusRingContrast({
      foreground: LIGHT_FOREGROUND,
      background: LIGHT_BACKGROUND,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringMixPercent: 50,
      ringOpacity: 1
    })
    const darkHalf = paintedChatFocusRingContrast({
      foreground: DARK_FOREGROUND,
      background: DARK_BACKGROUND,
      canvasMixPercent: 5,
      composerMixPercent: 4,
      ringMixPercent: 50,
      ringOpacity: 0.5
    })
    const darkFull = paintedChatFocusRingContrast({
      foreground: DARK_FOREGROUND,
      background: DARK_BACKGROUND,
      canvasMixPercent: 5,
      composerMixPercent: 4,
      ringMixPercent: 50,
      ringOpacity: 1
    })

    // Matches the reported Default light / Default dark measurements on the issue.
    expect(lightHalf).toBeCloseTo(1.78, 1)
    expect(darkHalf).toBeCloseTo(2.07, 1)
    expect(lightHalf).toBeLessThan(MIN_NON_TEXT_CONTRAST)
    expect(darkHalf).toBeLessThan(MIN_NON_TEXT_CONTRAST)
    expect(lightFull).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
    expect(darkFull).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
  })

  it('raises the terminal chat focus-ring mix so Solarized Light clears 3:1', () => {
    const fg = hexToRgb(SOLARIZED_LIGHT_FOREGROUND)
    const bg = hexToRgb(SOLARIZED_LIGHT_BACKGROUND)
    const probe = (value: string): Rgba | null => {
      if (value === SOLARIZED_LIGHT_FOREGROUND) {
        return fg
      }
      if (value === SOLARIZED_LIGHT_BACKGROUND) {
        return bg
      }
      return null
    }
    const fixedMixContrast = paintedChatFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringMixPercent: 44,
      ringOpacity: 1
    })
    const checkedMix = terminalChatFocusRingMix(
      { foreground: SOLARIZED_LIGHT_FOREGROUND, background: SOLARIZED_LIGHT_BACKGROUND },
      'light',
      probe
    )
    const checkedContrast = paintedChatFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringMixPercent: checkedMix,
      ringOpacity: 1
    })

    expect(fixedMixContrast).toBeCloseTo(1.72, 1)
    expect(fixedMixContrast).toBeLessThan(MIN_NON_TEXT_CONTRAST)
    expect(checkedMix).toBeGreaterThan(TERMINAL_CHAT_FOCUS_RING_BASE_MIX)
    expect(checkedContrast).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
  })

  it('keeps Solarized Light compact dictation ≥3:1 on the Other-row focus-within fill', () => {
    const fg = hexToRgb(SOLARIZED_LIGHT_FOREGROUND)
    const bg = hexToRgb(SOLARIZED_LIGHT_BACKGROUND)
    const probe = (value: string): Rgba | null => {
      if (value === SOLARIZED_LIGHT_FOREGROUND) {
        return fg
      }
      if (value === SOLARIZED_LIGHT_BACKGROUND) {
        return bg
      }
      return null
    }
    // Block-only search (~84%) clears the open-question tint but fails focus-within (~2.86:1).
    const blockOnlyMix = 84
    const blockOnlyOnFocusedRow = paintedOpenQuestionFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: 0,
      ringMixPercent: blockOnlyMix,
      openQuestionTint: 0.035,
      focusWithinTint: 0.05
    })
    // Fixture-measured Tailwind oklab composite of the focused Other row (Solarized Light).
    const fixtureFocusedRow: Rgba = [240, 234, 219, 1]
    const checkedMix = terminalChatFocusRingMix(
      { foreground: SOLARIZED_LIGHT_FOREGROUND, background: SOLARIZED_LIGHT_BACKGROUND },
      'light',
      probe
    )
    const checkedOnFocusedRow = paintedOpenQuestionFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: 0,
      ringMixPercent: checkedMix,
      openQuestionTint: 0.035,
      focusWithinTint: 0.05
    })
    const canvas = paintedChannels(mix(fg, bg, 0))
    const ring = paintedChannels(mix(fg, canvas, checkedMix))
    const checkedOnFixtureRow = contrastRatio(ring, fixtureFocusedRow)

    expect(blockOnlyOnFocusedRow).toBeCloseTo(2.86, 1)
    expect(blockOnlyOnFocusedRow).toBeLessThan(MIN_NON_TEXT_CONTRAST)
    expect(checkedMix).toBeGreaterThan(blockOnlyMix)
    expect(checkedOnFocusedRow).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
    expect(checkedOnFixtureRow).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
  })

  it('clears 3:1 for Match Terminal app-theme Solarized text (readable-corrected fg)', () => {
    // synthesizeTerminalAppTheme readableOn-corrected Solarized Light text on its canvas.
    const appForeground = '#56696f'
    const appBackground = SOLARIZED_LIGHT_BACKGROUND
    const fg = hexToRgb(appForeground)
    const bg = hexToRgb(appBackground)
    const probe = (value: string): Rgba | null => {
      if (value === appForeground) {
        return fg
      }
      if (value === appBackground) {
        return bg
      }
      return null
    }
    const fixedHalf = paintedChatFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringMixPercent: 50,
      ringOpacity: 1
    })
    const checkedMix = terminalChatFocusRingMix(
      { foreground: appForeground, background: appBackground },
      'light',
      probe
    )
    const checkedContrast = paintedChatFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringMixPercent: checkedMix,
      ringOpacity: 1
    })

    expect(fixedHalf).toBeCloseTo(2.06, 1)
    expect(fixedHalf).toBeLessThan(MIN_NON_TEXT_CONTRAST)
    expect(checkedMix).toBeGreaterThan(TERMINAL_CHAT_FOCUS_RING_BASE_MIX)
    expect(checkedContrast).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
  })

  it('includes the dark canvas lift for Match Terminal app-theme focus rings', () => {
    // CodeRabbit repro: dark Match Terminal without matchTerminalInterface.
    const foregroundHex = '#d0d0d0'
    const backgroundHex = '#484848'
    const fg = hexToRgb(foregroundHex)
    const bg = hexToRgb(backgroundHex)
    const probe = (value: string): Rgba | null => {
      if (value === foregroundHex) {
        return fg
      }
      if (value === backgroundHex) {
        return bg
      }
      return null
    }
    const canvasMix = CHAT_CANVAS_MIX.dark
    // Searching at 0% lift clears the zero-lift surfaces, but fails the focus-within
    // Other row once the dark 5% canvas lift is painted.
    const naiveMix = terminalChatFocusRingMix(
      { foreground: foregroundHex, background: backgroundHex },
      'dark',
      probe,
      0
    )
    const naiveContrast = paintedOpenQuestionFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: canvasMix,
      ringMixPercent: naiveMix,
      openQuestionTint: 0.04,
      focusWithinTint: 0.05
    })
    const checkedMix = terminalChatFocusRingMix(
      { foreground: foregroundHex, background: backgroundHex },
      'dark',
      probe,
      canvasMix
    )
    const checkedContrast = paintedOpenQuestionFocusRingContrast({
      foreground: fg,
      background: bg,
      canvasMixPercent: canvasMix,
      ringMixPercent: checkedMix,
      openQuestionTint: 0.04,
      focusWithinTint: 0.05
    })

    expect(naiveContrast).toBeCloseTo(2.9, 1)
    expect(naiveContrast).toBeLessThan(MIN_NON_TEXT_CONTRAST)
    expect(checkedMix).toBeGreaterThan(naiveMix)
    expect(checkedContrast).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST)
  })
})
