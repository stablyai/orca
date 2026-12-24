import type SyncDatabase from '../../sqlite/sync-database'
import { escapeRegex } from '../../../shared/text/regex-escaping'
import { identifierShadowTerms } from '../storage/session-search-identifier-split'
import { andExpression, orExpression } from './session-search-query-planner'

// The index keeps _ . - / + inside words, so a path or a word before a full stop is one longer word.

const MAX_PIECES = 12
const FULL_STOPS = /(?<!\.)\.+$/

/** The phrase as typed, and as the end of a sentence. */
export function sentencePhraseExpression(words: readonly string[]): string {
  const typed = words.join(' ')
  const phrase = typed.replace(FULL_STOPS, '')
  return orExpression([...new Set([typed, phrase, `${phrase}.`, `${phrase}...`])])
}

/** Rows that may hold every word inside a longer one; `writesInnerWords` settles which do. */
export function innerWordsExpression(words: readonly string[]): string {
  return words
    .map((word) => {
      const pieces = identifierShadowTerms(word.toLowerCase(), MAX_PIECES)
      return pieces.length > 0 ? andExpression(pieces) : `(${sentencePhraseExpression([word])})`
    })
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
  if (patterns.length === 0) {
    return () => true
  }
  const message = db.prepare('SELECT user_text, assistant_text FROM messages_fts WHERE rowid = ?')
  return (rowid) => {
    const text = Object.values(message.get(rowid) ?? {}).join('\n')
    return patterns.every((pattern) => pattern.test(text))
  }
}
