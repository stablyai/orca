import { describe, expect, it } from 'vitest'
import {
  contrastRatio,
  hexToRgb,
  mix,
  over,
  type Rgba
} from '../../../../../../shared/color/rgba-contrast'
import {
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
  const canvas = mix(args.foreground, args.background, args.canvasMixPercent)
  const composer = mix(args.foreground, canvas, args.composerMixPercent)
  const ring = mix(args.foreground, canvas, args.ringMixPercent)
  const painted = over([ring[0], ring[1], ring[2], args.ringOpacity], composer)
  return contrastRatio(painted, composer)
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
})
