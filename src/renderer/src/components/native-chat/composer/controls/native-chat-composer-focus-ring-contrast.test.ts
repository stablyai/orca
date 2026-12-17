import { describe, expect, it } from 'vitest'
import { contrastRatio, mix, over, type Rgba } from '../../../../../../shared/color/rgba-contrast'

/** Default light theme `--foreground` / `--background` from main.css. */
const LIGHT_FOREGROUND: Rgba = [10, 10, 10, 1]
const LIGHT_BACKGROUND: Rgba = [255, 255, 255, 1]
/** Default dark theme `--foreground` / `--background` from main.css. */
const DARK_FOREGROUND: Rgba = [240, 240, 240, 1]
const DARK_BACKGROUND: Rgba = [10, 10, 10, 1]

const MIN_NON_TEXT_CONTRAST = 3

/**
 * How `--chat-focus-ring` paints on the composer when the shared Button applies
 * `ring-ring` at the given opacity (Button's default is 50%).
 *
 * Hardcoded mixes match `:root` / `.dark` + `--chat-focus-ring` in main.css and
 * the light/dark `--chat-composer-mix` values from native-chat-appearance-style.ts.
 */
function paintedChatFocusRingContrast(args: {
  foreground: Rgba
  background: Rgba
  canvasMixPercent: number
  composerMixPercent: number
  ringOpacity: number
}): number {
  const canvas = mix(args.foreground, args.background, args.canvasMixPercent)
  const composer = mix(args.foreground, canvas, args.composerMixPercent)
  const ring = mix(args.foreground, canvas, 50)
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
      ringOpacity: 0.5
    })
    const lightFull = paintedChatFocusRingContrast({
      foreground: LIGHT_FOREGROUND,
      background: LIGHT_BACKGROUND,
      canvasMixPercent: 0,
      composerMixPercent: 0,
      ringOpacity: 1
    })
    const darkHalf = paintedChatFocusRingContrast({
      foreground: DARK_FOREGROUND,
      background: DARK_BACKGROUND,
      canvasMixPercent: 5,
      composerMixPercent: 4,
      ringOpacity: 0.5
    })
    const darkFull = paintedChatFocusRingContrast({
      foreground: DARK_FOREGROUND,
      background: DARK_BACKGROUND,
      canvasMixPercent: 5,
      composerMixPercent: 4,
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
})
