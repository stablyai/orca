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
const WORD = /\S+/g
// Quotes and punctuation around a word or an assigned value: "x", (x), x. and key=x all match x.
const LEADING_EDGE = /^["'`([{<,;]+/
const TRAILING_EDGE = /["'`)\]}>,;.!?]+$/
const ASSIGNMENT = /([=:])/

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

/** Redactions a stored text carries, counted by their markers so a second pass never counts twice. */
export function countSessionSearchRedactions(text: string): number {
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

/** Replace `part` inside its edges when listed; every span is checked in place, never searched for. */
function redactListedSpan(part: string, listed: ReadonlySet<string>): string {
  const lead = LEADING_EDGE.exec(part)?.[0].length ?? 0
  const trail = TRAILING_EDGE.exec(part.slice(lead))?.[0].length ?? 0
  const bare = part.slice(lead, part.length - trail)
  return bare && listed.has(sha256(bare))
    ? `${part.slice(0, lead)}${LISTED_TEXT_REDACTION}${part.slice(part.length - trail)}`
    : part
}

/** A listed word is replaced whole, without its edges, or as any key or value of `a=b` / `a:b`. */
function redactListedWords(text: string, listed: ReadonlySet<string>): string {
  if (listed.size === 0) {
    return text
  }
  return text.replace(WORD, (word) => {
    if (listed.has(sha256(word))) {
      return LISTED_TEXT_REDACTION
    }
    const whole = redactListedSpan(word, listed)
    if (whole !== word) {
      return whole
    }
    return word
      .split(ASSIGNMENT)
      .map((part) => (part === '=' || part === ':' ? part : redactListedSpan(part, listed)))
      .join('')
  })
}

/** Text as the index may store it: known credential shapes, then listed words, replaced. Shapes go
 *  first so a listed credential key (`password`) still has its value redacted. Run it on a whole
 *  message, before it is cut into rows, so a label and its value are seen together. */
export function redactSessionSearchText(
  text: string,
  privacy: SessionSearchPrivacy
): { text: string; redactions: number } {
  if (text.length === 0) {
    return { text, redactions: 0 }
  }
  const before = countSessionSearchRedactions(text)
  const redacted = redactListedWords(redactString(text), privacy.neverIndexSha256)
  return {
    text: redacted,
    redactions: Math.max(0, countSessionSearchRedactions(redacted) - before)
  }
}

export function isSessionSearchExcluded(
  privacy: SessionSearchPrivacy,
  sessionId: string | null | undefined
): boolean {
  return typeof sessionId === 'string' && privacy.excludedSessionIds.has(sessionId)
}
