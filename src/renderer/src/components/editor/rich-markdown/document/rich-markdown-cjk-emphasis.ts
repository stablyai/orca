import { CJK } from '../../../../../../shared/markdown/markdown-plain-delimiters'

// Marked's GFM emphasis punctuation, minus the `*` run itself.
const PUNCTUATION = String.raw`(?![*~])[\p{P}\p{S}]`
const MASK = '!'
// CJK first so the lookbehind only runs at CJK positions: linear on long `*` runs.
const CJK_BESIDE_PUNCTUATED_RUN = new RegExp(
  String.raw`${CJK.source}(?:(?<=${PUNCTUATION}\*+${CJK.source})|(?=\*+${PUNCTUATION}))`,
  'gu'
)
const CJK_AFTER_RUN = new RegExp(String.raw`^\*+(${CJK.source})`, 'u')
const PUNCTUATED_RUN = new RegExp(String.raw`\*+${PUNCTUATION}`, 'uy')

/** Marked emStrongMask hook: a `*` run between punctuation and CJK can open or close, as in Preview and chat. */
export function maskCjkBesidePunctuatedAsterisks(maskedSrc: string): string {
  // Keep UTF-16 length: marked slices maskedSrc by src offsets.
  return maskedSrc.includes('*')
    ? maskedSrc.replace(CJK_BESIDE_PUNCTUATED_RUN, (char) => MASK.repeat(char.length))
    : maskedSrc
}

/** Marked never rescans the opener, so its mask on the next CJK only hides the closer after it (`：**不**要`). */
export function unmaskCjkAfterOpener(src: string, maskedSrc: string): string {
  const match = CJK_AFTER_RUN.exec(src)
  if (!match) {
    return maskedSrc
  }
  const char = match[1]
  const at = maskedSrc.length - src.length + match[0].length - char.length
  PUNCTUATED_RUN.lastIndex = match[0].length
  if (maskedSrc[at] !== MASK || PUNCTUATED_RUN.test(src)) {
    return maskedSrc
  }
  return maskedSrc.slice(0, at) + char + maskedSrc.slice(at + char.length)
}

/** CJK before a `*` run must not stop it opening onto punctuation (`は**「`); read the mask, as prevChar is one UTF-16 unit. */
export function cjkFriendlyEmphasisPrevChar(
  src: string,
  maskedSrc: string,
  prevChar: string
): string {
  return src.startsWith('*') && maskedSrc[maskedSrc.length - src.length - 1] === MASK
    ? ''
    : prevChar
}
