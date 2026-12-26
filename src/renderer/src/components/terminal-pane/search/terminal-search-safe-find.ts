import type { SearchAddon } from '@xterm/addon-search'
import { escapeRegex } from '../../../../../shared/text/regex-escaping'

type SearchOptions = Parameters<SearchAddon['findNext']>[1]

/** A narrow/unreflowed viewport can make addon decoration width negative. Navigation already ran, so swallow that error to preserve search and drop this frame’s highlight (crash 0b9ab636). */
export function safeFind(
  search: (term: string, options?: SearchOptions) => boolean,
  term: string,
  options?: SearchOptions
): boolean {
  try {
    return search(...matchEitherNormalForm(term, options))
  } catch (error) {
    if (isDecorationPositiveIntegerError(error)) {
      return false
    }
    if (options?.regex && error instanceof SyntaxError) {
      // A half-typed regex like `(` cannot compile yet; an empty search clears old matches.
      return search('', options)
    }
    throw error
  }
}

// Accents, Hangul finals, kana voicing marks. Not U+0345: the `i` flag folds it to the letter ι.
const DECOMPOSED_LETTER_TAIL = '[\\u0300-\\u0344\\u0346-\\u036f\\u11a8-\\u11ff\\u3099\\u309a]'

// Capitals the regex `i` flag does not pair with their lowercase, as plain-text search does.
const CAPITAL_BY_LOWERCASE = new Map(
  Array.from('\u1e9e\u03f4\u2126\u212a\u212bᾈᾉᾊᾋᾌᾍᾎᾏᾘᾙᾚᾛᾜᾝᾞᾟᾨᾩᾪᾫᾬᾭᾮᾯᾼῌῼ', (capital) => [
    capital.toLowerCase(),
    capital
  ])
)

// Without the `u` flag, `i` folds no letter outside the basic plane (Deseret, Osage).
function unfoldedCapital(letter: string, lowercase: string): string | undefined {
  return letter.length > 1 ? letter.toUpperCase() : CAPITAL_BY_LOWERCASE.get(lowercase)
}

// macOS prints many file names decomposed (NFD), but keyboards type them composed (NFC).
function matchEitherNormalForm(term: string, options?: SearchOptions): [string, SearchOptions] {
  const composed = term.normalize('NFC')
  if (options?.regex || composed === term.normalize('NFD')) {
    return [term, options]
  }
  // Per letter, since a typed path and a tab-completed one mix both forms on one line.
  const letters = Array.from(composed, (letter) => {
    const variants = new Set([letter, letter.normalize('NFD')])
    const lowercase = letter.toLowerCase()
    const capital = options?.caseSensitive ? undefined : unfoldedCapital(letter, lowercase)
    if (capital) {
      variants.add(letter === capital ? lowercase : capital)
    }
    return variants.size === 1 ? escapeRegex(letter) : `(?:${[...variants].join('|')})`
  })
  // The query as given too: pasted text can be in neither form, like ê plus a separate acute.
  const spellings = `(?:${escapeRegex(term)}|${letters.join('')})`
  // The match may not stop inside a letter: decomposed 기 is also how 김 starts.
  return [`${spellings}(?!${DECOMPOSED_LETTER_TAIL})`, { ...options, regex: true }]
}

function isDecorationPositiveIntegerError(error: unknown): boolean {
  return error instanceof Error && /only accepts positive integers/i.test(error.message)
}
