import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import notoColorEmojiUrl from '../../../assets/fonts/NotoColorEmoji-COLRv1.woff2?url'

/** The family every chat font stack ends with; it exists only once the system emoji font draws blank. */
export const NATIVE_CHAT_EMOJI_FALLBACK_FAMILY = 'Orca Emoji Fallback'

const CHAT_FONT_STACKS: readonly `--${string}`[] = ['--chat-font-family', '--chat-code-font-family']
const LISTED_SYSTEM_EMOJI =
  /(?<=^|,)\s*(?=(?:(["'])Apple Color Emoji\1|Apple\s+Color\s+Emoji)\s*(?:,|$))/i

// Emoji, plus the keycap bases, joiner, variation selector, keycap mark and tag letters their sequences use.
const EMOJI_UNICODE_RANGE = [
  'U+23',
  'U+2A',
  'U+30-39',
  'U+A9',
  'U+AE',
  'U+200D',
  'U+203C',
  'U+2049',
  'U+20E3',
  'U+2122',
  'U+2139',
  'U+2194-21AA',
  'U+231A-23FF',
  'U+24C2',
  'U+25AA-25FE',
  'U+2600-27BF',
  'U+2934-2935',
  'U+2B05-2B55',
  'U+3030',
  'U+303D',
  'U+3297',
  'U+3299',
  'U+FE0F',
  'U+1F000-1FAFF',
  'U+E0020-E007F'
].join(', ')

let checked = false

/** Under macOS Lockdown Mode, Apple Color Emoji is decoded by an ImageIO service that Chromium's
 *  renderer sandbox cannot reach: every emoji takes its space but draws nothing. */
function systemEmojiDrawsBlank(): boolean {
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) {
    return false
  }
  context.font = '24px sans-serif'
  context.textBaseline = 'top'
  context.fillText('\u{1F600}', 0, 0)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] !== 0) {
      return false
    }
  }
  return true
}

/** Gives chat text a bundled color emoji font (COLR, drawn by Skia without ImageIO) only on a Mac whose
 *  system emoji font draws blank; everyone else keeps their system emoji. */
export function ensureEmojiFallbackFont(): void {
  if (checked || !isMacUserAgent() || typeof document === 'undefined' || !document.fonts) {
    return
  }
  checked = true
  if (systemEmojiDrawsBlank()) {
    document.fonts.add(
      new FontFace(NATIVE_CHAT_EMOJI_FALLBACK_FAMILY, `url(${JSON.stringify(notoColorEmojiUrl)})`, {
        display: 'swap',
        unicodeRange: EMOJI_UNICODE_RANGE
      })
    )
  }
}

/** A font setting can list the system emoji font, whose blanks would come before the end of the stack. */
export function preferEmojiFallback<Style extends Record<`--${string}`, string | number>>(
  style: Style
): Style {
  const fallback = ` '${NATIVE_CHAT_EMOJI_FALLBACK_FAMILY}', `
  const stacks = CHAT_FONT_STACKS.map((name) => [
    name,
    String(style[name]).replace(LISTED_SYSTEM_EMOJI, fallback)
  ])
  return { ...style, ...Object.fromEntries(stacks) }
}
