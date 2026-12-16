import { CJK } from '../../../../../../shared/markdown/markdown-plain-delimiters'

// Marked's GFM emphasis punctuation, minus the `*` run itself.
const PUNCTUATION = String.raw`(?![*~])[\p{P}\p{S}]`
const CJK_BESIDE_PUNCTUATED_RUN = new RegExp(
  String.raw`(?<=${PUNCTUATION}\*+)${CJK.source}|${CJK.source}(?=\*+${PUNCTUATION})`,
  'gu'
)

/** Marked emStrongMask hook: a `*` run between punctuation and CJK can open or close, as in Preview and chat. */
export function maskCjkBesidePunctuatedAsterisks(maskedSrc: string): string {
  // Keep UTF-16 length: marked slices maskedSrc by src offsets.
  return maskedSrc.includes('*')
    ? maskedSrc.replace(CJK_BESIDE_PUNCTUATED_RUN, (char) => '!'.repeat(char.length))
    : maskedSrc
}

/** CJK before a `*` run must not stop it opening onto punctuation (`は**「`). */
export function cjkFriendlyEmphasisPrevChar(src: string, prevChar: string): string {
  return src.startsWith('*') && CJK.test(prevChar) ? '' : prevChar
}
