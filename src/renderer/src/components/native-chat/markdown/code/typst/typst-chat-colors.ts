import { readElementColorScheme } from '@/lib/syntax-highlighting/syntax-color-scheme'
import { probeComputedColor } from '#shared/color/browser-color-probe'
import { mix, over, readableOn, rgbaToHex } from '#shared/color/rgba-contrast'

type TypstInks = { fg: string; muted: string; border: string; bg: string; 'code-bg': string }
/** `inks` is missing when the chat's colors can't be read; the built-in ones then stand. */
export type TypstChatColors = { dark: boolean; inks?: TypstInks }

// How much of the text's color lines and code boxes take, as in the built-in palettes.
const BORDER_PERCENT = 22
const CODE_PERCENT = 6
// WCAG AA for text, and for large or secondary text.
const TEXT_CONTRAST = 4.5
const MUTED_CONTRAST = 3

/** The chat's text and background as it paints them around a code block. */
export function readTypstChatColors(block: Element): TypstChatColors {
  const dark = readElementColorScheme(block) === 'dark'
  const styles = getComputedStyle(block)
  const read = (name: string): ReturnType<typeof probeComputedColor> =>
    probeComputedColor(styles.getPropertyValue(name).trim())
  const canvas = read('--chat-canvas')
  const surface = read('--chat-code-surface')
  const text = read('--chat-foreground')
  const faint = read('--chat-foreground-faint')
  if (!canvas || !surface || !text || !faint) {
    return { dark }
  }
  const bg = over(surface, canvas)
  const fg = readableOn(over(text, bg), [bg], !dark, TEXT_CONTRAST)
  return {
    dark,
    inks: {
      fg: rgbaToHex(fg),
      muted: rgbaToHex(readableOn(over(faint, bg), [bg], !dark, MUTED_CONTRAST)),
      border: rgbaToHex(mix(fg, bg, BORDER_PERCENT)),
      bg: rgbaToHex(bg),
      'code-bg': rgbaToHex(mix(fg, bg, CODE_PERCENT))
    }
  }
}
