import type { Tokens } from 'marked'
import { CJK } from '../../../../../../shared/markdown/markdown-plain-delimiters'
import { isHighSurrogate } from '../../../../../../shared/text/surrogate-safe-text-slice'

// Marked's GFM emphasis punctuation, minus the `*` run itself.
const PUNCTUATION = String.raw`(?![*~])[\p{P}\p{S}]`
const MASK = '!'
// CJK first so the lookbehind only runs at CJK positions: linear on long `*` runs.
const CJK_BESIDE_PUNCTUATED_RUN = new RegExp(
  String.raw`${CJK.source}(?:(?<=${PUNCTUATION}\*+${CJK.source})|(?=\*+${PUNCTUATION}))`,
  'gu'
)
// Marked's GFM `notPunctSpace`: only then does the CJK class decide how the closer reads.
const CJK_BETWEEN_RUNS = new RegExp(String.raw`^(\*+)(${CJK.source})\*+(?=[^\s\p{P}\p{S}]|~)`, 'u')
const OPENER_WINDOW = 16

/** Marked emStrongMask hook: a `*` run between punctuation and CJK can open or close, as in Preview and chat. */
export function maskCjkBesidePunctuatedAsterisks(maskedSrc: string): string {
  // Keep UTF-16 length: marked slices maskedSrc by src offsets.
  return maskedSrc.includes('*')
    ? maskedSrc.replace(CJK_BESIDE_PUNCTUATED_RUN, (char) => MASK.repeat(char.length))
    : maskedSrc
}

/**
 * Marked never rescans the opener, so its mask on the next CJK only hides the closer after it (`：**不**要`).
 * Unmask a doubling window of the tail marked reads, so each opener copies about what marked scans.
 */
export function scanWithCjkAfterOpenerUnmasked(
  src: string,
  maskedSrc: string,
  scan: (maskedSrc: string) => Tokens.Em | Tokens.Strong | undefined
): Tokens.Em | Tokens.Strong | undefined {
  const match = CJK_BETWEEN_RUNS.exec(src)
  const at = maskedSrc.length - src.length + (match?.[1].length ?? 0)
  if (!match || maskedSrc[at] !== MASK) {
    return scan(maskedSrc)
  }
  const char = match[2]
  const rest = at + char.length
  for (let size = OPENER_WINDOW; ; size *= 2) {
    let end = Math.min(rest + size, maskedSrc.length)
    // Never end on a run or half a pair: marked would read the window end as the run's neighbour.
    while (
      end < maskedSrc.length &&
      (maskedSrc[end - 1] === '*' || isHighSurrogate(maskedSrc.charCodeAt(end - 1)))
    ) {
      end += 1
    }
    const token = scan(char + maskedSrc.slice(rest, end))
    if (token || end === maskedSrc.length) {
      return token
    }
  }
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
