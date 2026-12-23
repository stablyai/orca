import type { Tokenizer } from 'marked'
import { CJK } from '../../../../../../shared/markdown/markdown-plain-delimiters'

const CJK_SOURCE = CJK.source
// Marked's GFM classes: `~` is not punctuation next to emphasis.
const PUNCT = String.raw`(?!~)[\p{P}\p{S}]`
const PUNCT_SPACE = String.raw`(?!~)[\s\p{P}\p{S}]`
const NOT_PUNCT_SPACE = String.raw`(?:[^\s\p{P}\p{S}]|~)`
const BETWEEN_PUNCT_AND_CJK = String.raw`(?!\*)${PUNCT}\*+${CJK_SOURCE}|${CJK_SOURCE}\*+(?!\*)${PUNCT}`

// Marked's emStrongRDelimAst, except that a run between punctuation and CJK can open or close (group 5).
const CLOSING_ASTERISKS = new RegExp(
  [
    String.raw`^[^_*]*?__[^_*]*?\*[^_*]*?(?=__)`,
    String.raw`[^*]+(?=[^*])`,
    String.raw`(?!\*)${PUNCT}(\*+)(?=[\s]|$)`,
    String.raw`(?!${BETWEEN_PUNCT_AND_CJK})${NOT_PUNCT_SPACE}(\*+)(?!\*)(?=${PUNCT_SPACE}|$)`,
    String.raw`(?!${BETWEEN_PUNCT_AND_CJK})(?!\*)${PUNCT_SPACE}(\*+)(?=${NOT_PUNCT_SPACE})`,
    String.raw`[\s](\*+)(?!\*)(?=${PUNCT})`,
    String.raw`(?:(?!\*)${PUNCT}|${CJK_SOURCE}(?=\*+(?!\*)${PUNCT}))(\*+)(?!\*)(?=${PUNCT}|${CJK_SOURCE})`,
    String.raw`${NOT_PUNCT_SPACE}(\*+)(?=${NOT_PUNCT_SPACE})`
  ].join('|'),
  'gu'
)

/** Let `*` runs between punctuation and CJK text open or close emphasis, as Preview and chat do. */
export function applyCjkEmphasisRules(tokenizer: Tokenizer): void {
  const { rules } = tokenizer
  if (rules.inline.emStrongRDelimAst !== CLOSING_ASTERISKS) {
    tokenizer.rules = {
      ...rules,
      inline: { ...rules.inline, emStrongRDelimAst: CLOSING_ASTERISKS }
    }
  }
}

/** The character before an opening run, or none when CJK text there must not stop the run from opening. */
export function precedingEmphasisCharacter(source: string, previous: string): string {
  return source.startsWith('*') && CJK.test(previous) ? '' : previous
}
