import { createHash } from 'node:crypto'
import { redactString } from '../../../shared/observability/redactor'
import type { AiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'

/** What the owner keeps out of this index: whole sessions, and words by their SHA-256. */
export type SessionSearchPrivacy = {
  excludedSessionIds: ReadonlySet<string>
  neverIndexSha256: ReadonlySet<string>
}

export type SessionSearchPrivacyLists = Pick<
  AiVaultSearchSettings,
  'excludedSessionIds' | 'neverIndexSha256'
>

export const NO_SESSION_SEARCH_PRIVACY: SessionSearchPrivacy = {
  excludedSessionIds: new Set(),
  neverIndexSha256: new Set()
}

const LISTED_TEXT_REDACTION = '[redacted:listed]'

const REDACTION_MARKER = '[redacted'
// Long messages are indexed in chunks; a key block cut by a chunk start has its END but no BEGIN.
const PEM_TAIL = /^(?:(?!-----BEGIN [A-Z ]+-----)[\s\S])*?-----END [A-Z ]+-----/
const WORD = /\S+/g
// Quotes and punctuation around a word; a listed secret still matches inside "x", (x) or x.
const WORD_EDGES = /^[\s"'`([{<,;]+|[\s"'`)\]}>,;.!?]+$/g
// A listed word longer than this is never hashed, so one huge token cannot stall the indexer.
const LISTED_WORD_MAX_LENGTH = 512

export function sessionSearchPrivacy(lists: SessionSearchPrivacyLists): SessionSearchPrivacy {
  return {
    excludedSessionIds: new Set(lists.excludedSessionIds),
    neverIndexSha256: new Set(lists.neverIndexSha256)
  }
}

export function sessionSearchPrivacyLists(
  privacy: SessionSearchPrivacy
): SessionSearchPrivacyLists {
  return {
    excludedSessionIds: [...privacy.excludedSessionIds].toSorted(),
    neverIndexSha256: [...privacy.neverIndexSha256].toSorted()
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function countMarkers(text: string): number {
  let count = 0
  for (
    let at = text.indexOf(REDACTION_MARKER);
    at !== -1;
    at = text.indexOf(REDACTION_MARKER, at + 1)
  ) {
    count++
  }
  return count
}

/** The parts of one word a listed hash may name: the word, without its edges, and an assigned value. */
function listedWordCandidates(word: string): string[] {
  const bare = word.replace(WORD_EDGES, '')
  const candidates = [word, bare]
  const assigned = /^[^=:]+[=:](.+)$/.exec(bare)?.[1]
  if (assigned) {
    candidates.push(assigned.replace(WORD_EDGES, ''))
  }
  return candidates
}

function redactListedWords(
  text: string,
  listed: ReadonlySet<string>
): { text: string; count: number } {
  if (listed.size === 0) {
    return { text, count: 0 }
  }
  let count = 0
  const redacted = text.replace(WORD, (word) => {
    if (word.length > LISTED_WORD_MAX_LENGTH) {
      return word
    }
    for (const candidate of listedWordCandidates(word)) {
      if (candidate && listed.has(sha256(candidate))) {
        count++
        return word.replace(candidate, LISTED_TEXT_REDACTION)
      }
    }
    return word
  })
  return { text: redacted, count }
}

/** Text as the index may store it: listed words, then known credential shapes, replaced. */
export function redactSessionSearchText(
  text: string,
  privacy: SessionSearchPrivacy
): { text: string; redactions: number } {
  if (text.length === 0) {
    return { text, redactions: 0 }
  }
  const listed = redactListedWords(text, privacy.neverIndexSha256)
  const before = countMarkers(listed.text)
  const tailFree = listed.text.includes('-----END ')
    ? listed.text.replace(PEM_TAIL, '[redacted:pem]')
    : listed.text
  const shaped = redactString(tailFree)
  return {
    text: shaped,
    redactions: listed.count + Math.max(0, countMarkers(shaped) - before)
  }
}

export function isSessionSearchExcluded(
  privacy: SessionSearchPrivacy,
  sessionId: string | null | undefined
): boolean {
  return typeof sessionId === 'string' && privacy.excludedSessionIds.has(sessionId)
}
