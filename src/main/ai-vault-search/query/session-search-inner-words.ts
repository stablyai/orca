import type SyncDatabase from '../../sqlite/sync-database'
import { escapeRegex } from '#shared/text/regex-escaping'
import { identifierShadowTerms } from '../storage/session-search-identifier-split'
import type { SessionSearchScope } from './session-search-engine-types'
import {
  andExpression,
  orExpression,
  quoteFtsTerm,
  scopedExpression
} from './session-search-query-planner'

// The index keeps _ . - / + inside words, so a path or a word before a full stop is one longer word.

const MAX_PIECES = 12
const FULL_STOPS = /(?<!\.)\.+$/

/** Only the spellings that differ from the typed phrase: repeating it would search it twice. */
export function sentenceEndExpression(words: readonly string[]): string {
  const typed = words.join(' ')
  const phrase = typed.replace(FULL_STOPS, '')
  return orExpression([phrase, `${phrase}.`, `${phrase}...`].filter((ending) => ending !== typed))
}

function wordOrSentenceEnd(word: string): string {
  return `(${quoteFtsTerm(word)} OR ${sentenceEndExpression([word])})`
}

export function everyWordExpression(words: readonly string[]): string {
  return words.map(wordOrSentenceEnd).join(' AND ')
}

export function anySentenceEndExpression(words: readonly string[]): string {
  return words.map((word) => sentenceEndExpression([word])).join(' OR ')
}

/** Rows that may hold every word inside a longer one; `writesInnerWords` settles which do. Null for
 *  plain prose, whose common words would cost a second broad search. */
export function innerWordsExpression(
  words: readonly string[],
  scope: SessionSearchScope
): string | null {
  const pieces = words.map((word) => identifierShadowTerms(word.toLowerCase(), MAX_PIECES))
  if (pieces.every((terms) => terms.length === 0)) {
    return null
  }
  // Pieces are indexed beside the text, so only the other words can keep to the scope's columns.
  return words
    .map((word, at) =>
      pieces[at].length > 0
        ? andExpression(pieces[at])
        : scopedExpression(scope, wordOrSentenceEnd(word))
    )
    .join(' AND ')
}

const NOT_MID_WORD = '(?!(?<=[a-z0-9])[a-z0-9])'

/** Pieces match in any order and from any word, so the message must also write each word out. */
export function writesInnerWords(
  db: SyncDatabase,
  words: readonly string[]
): (rowid: number) => boolean {
  const patterns = words
    .filter((word) => identifierShadowTerms(word.toLowerCase(), 1).length > 0)
    .map((word) => escapeRegex(word.replace(FULL_STOPS, '')))
    .map((word) => new RegExp(`${NOT_MID_WORD}${word}${NOT_MID_WORD}`, 'i'))
  const message = db.prepare('SELECT user_text, assistant_text FROM messages_fts WHERE rowid = ?')
  return (rowid) => {
    const text = Object.values(message.get(rowid) ?? {}).join('\n')
    return patterns.every((pattern) => pattern.test(text))
  }
}
