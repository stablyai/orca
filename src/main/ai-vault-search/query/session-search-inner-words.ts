import type SyncDatabase from '../../sqlite/sync-database'
import { escapeRegex } from '#shared/text/regex-escaping'
import {
  CJK_EDGE_SUFFIX_LENGTH,
  CJK_TOKEN_SEPARATOR,
  completeCjkProse,
  hasCjk
} from '../storage/session-search-cjk'
import { identifierShadowTerms } from '../storage/session-search-identifier-split'
import type { SessionSearchScope } from './session-search-engine-types'
import {
  andExpression,
  phraseMatchExpression,
  type SessionSearchMatchExpression,
  termMatchExpression
} from './session-search-query-planner'

// The index keeps _ . - / + inside words, so a path or a word before a full stop is one longer word.

const MAX_PIECES = 12
const FULL_STOPS = /(?<!\.)\.+$/

export function withoutSentenceEnd(word: string): string {
  return word.replace(FULL_STOPS, '')
}

/** Expand only the last term. Every spelling keeps the planner's prose and split-syllable guards. */
export function sentenceEndExpression(
  words: readonly string[],
  scope: SessionSearchScope
): SessionSearchMatchExpression {
  const typed = words.at(-1) ?? ''
  const prefix = words.slice(0, -1)
  const stem = withoutSentenceEnd(typed)
  const variants = [stem, `${stem}.`, `${stem}...`]
    .filter((ending) => ending !== typed)
    .map((ending) => phraseMatchExpression([...prefix, ending], scope))
  return {
    match: variants.map((v) => v.match).join(' OR '),
    scoped: variants.map((v) => v.scoped).join(' OR '),
    cjk: variants.some((v) => v.cjk)
  }
}

function wordOrSentenceEnd(word: string, scope: SessionSearchScope): string {
  return `(${termMatchExpression(word, scope)} OR ${sentenceEndExpression([word], scope).scoped})`
}

export function everyWordExpression(words: readonly string[], scope: SessionSearchScope): string {
  return words.map((word) => wordOrSentenceEnd(word, scope)).join(' AND ')
}

export function anySentenceEndExpression(
  words: readonly string[],
  scope: SessionSearchScope
): string {
  return words.map((word) => sentenceEndExpression([word], scope).scoped).join(' OR ')
}

// The private separator must never match an artificial gap between index tokens.
function innerPieces(word: string): string[] {
  if (word.includes(CJK_TOKEN_SEPARATOR)) {
    return []
  }
  return identifierShadowTerms(word.toLowerCase(), MAX_PIECES)
}

/** Rows that may hold every word inside a longer one; `writesInnerWords` settles which do. Null for
 *  plain prose, whose common words would cost a second broad search. */
export function innerWordsExpression(
  words: readonly string[],
  scope: SessionSearchScope
): string | null {
  const pieces = words.map(innerPieces)
  if (pieces.every((terms) => terms.length === 0)) {
    return null
  }
  // Pieces are indexed beside the text, so only the other words can keep to the scope's columns.
  return words
    .map((word, at) => {
      if (!pieces[at].length) {
        return wordOrSentenceEnd(word, scope)
      }
      return andExpression(pieces[at])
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
    .filter((word) => innerPieces(word).length > 0)
    .map((word) => {
      const stem = withoutSentenceEnd(word)
      const compose = hasCjk(stem)
      const literal = escapeRegex(compose ? stem.normalize('NFC') : stem)
      return { compose, pattern: new RegExp(`${NOT_MID_WORD}${literal}${NOT_MID_WORD}`, 'i') }
    })
  const composeCjk = patterns.some((p) => p.compose)
  const message = db.prepare(
    'SELECT user_text, assistant_text, substr(identifiers, ?) AS edge FROM messages_fts WHERE rowid = ?'
  )
  return (rowid) => {
    const row = message.get(-CJK_EDGE_SUFFIX_LENGTH, rowid)
    if (!row) {
      return false
    }
    const fields = [String(row.user_text ?? ''), String(row.assistant_text ?? '')]
    const text = fields.join('\n')
    const composed = composeCjk
      ? fields
          .map((field) => completeCjkProse(field, String(row.edge ?? '')).normalize('NFC'))
          .join('\n')
      : text
    return patterns.every(({ compose, pattern }) => pattern.test(compose ? composed : text))
  }
}
