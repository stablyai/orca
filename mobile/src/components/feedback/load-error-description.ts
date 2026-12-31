import type { Translate } from '../../i18n/mobile-i18n'
import { missingMethodText } from '../../transport/rpc/mobile-method-unavailable'

export type LoadErrorDescription = {
  message: string
  /** Raw host or transport text, shown only behind a Details disclosure. */
  details: string | null
}

const LONGEST = 160
const TRANSPORT_FAILURE =
  /\bE(CONNRESET|CONNREFUSED|TIMEDOUT|PIPE|NOTFOUND|HOSTUNREACH)\b|socket|connection (closed|lost|reset|interrupted|replaced|retry limit|migration)|^relay session\b|timed out|^not connected\b/i
// RPC codes, method names ("Unknown method: git.history") and a service's own failure ("HTTP 502: Bad Gateway").
const PROTOCOL_TEXT =
  /\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+ failed\b|\bHTTP 5\d\d\b|\bmethod:? \S+\.\S|\([a-z]+\.[a-z]+[A-Z]\w*\)/
// An absolute path, but not one in a link; the last group is its own name.
const ABSOLUTE_PATH = /(^|[\s'"(`])(?:(?:\/[^\s/'"]+)+\/|[A-Z]:\\(?:[^\s\\'"]+\\)*)([^\s/\\'"]*)/
// Text for a log, not a sentence a person can act on.
const RAW_TEXT = [
  // Stack frames, Node tags and system errors ("EACCES: …").
  /\n|\bat \S+ \(|\(node:|^E[A-Z]{3,}\b/,
  /^(fatal|error):/i,
  PROTOCOL_TEXT,
  ABSOLUTE_PATH
]

function systemErrorMessage(code: string | undefined, t: Translate): string | null {
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return t('common.loadError.denied', 'Your computer didn’t give Orca permission for this.')
    case 'EEXIST':
      return t('common.loadError.exists', 'Something with this name already exists.')
    case 'ENOENT':
      return t('common.loadError.missing', 'This is no longer on your computer.')
    case 'ENOSPC':
      return t('common.loadError.diskFull', 'Your computer’s disk is full.')
    case undefined:
    default:
      return null
  }
}

const rawText = (error: unknown): string =>
  (error instanceof Error ? error.message : typeof error === 'string' ? error : '').trim()
const isRaw = (raw: string, longest: number): boolean =>
  raw.length > longest || RAW_TEXT.some((pattern) => pattern.test(raw))
/** Plain words for a code a computer answers with; null when it is none of those. */
export const knownErrorText = (raw: string, t: Translate): string | null =>
  raw === 'runtime_unavailable'
    ? t(
        'common.loadError.stillLoading',
        'Orca on your computer is still loading. Try again in a moment.'
      )
    : systemErrorMessage(/^E[A-Z]+\b/.exec(raw)?.[0], t)

/**
 * One line for a toast or a row, which has no room for Details. An error without plain words keeps its own first
 * line, less its code and full paths, so the reason isn't lost.
 */
export function loadErrorLine(error: unknown, t: Translate): string {
  const raw = rawText(error)
  const known = knownErrorText(raw, t)
  if (known || !isRaw(raw, LONGEST) || TRANSPORT_FAILURE.test(raw) || PROTOCOL_TEXT.test(raw)) {
    return known ?? describeLoadError(error, t).message
  }
  const line = raw
    .split('\n', 1)[0]!
    .replace(/^(?:fatal|error|E[A-Z]+):\s*/i, '')
    // Node's trailing system call: ", open '/a/b'".
    .replace(/, [a-z]+ '.*$/, '')
    .replace(new RegExp(ABSOLUTE_PATH, 'g'), '$1$2')
  return `${line.charAt(0).toUpperCase()}${line.slice(1, LONGEST)}`
}

/** Plain words for a call that never got its answer; null for any other failure. Not for a host's own
 *  refusal, whose "timed out" can be about something else. */
export function unreachableText(raw: string, t: Translate): string | null {
  return TRANSPORT_FAILURE.test(raw)
    ? t('common.loadError.unreachable', "Couldn't reach your computer. Try again.")
    : null
}

/** Turns a load failure into one translated sentence, keeping raw text for Details. */
export function describeLoadError(
  error: unknown,
  t: Translate,
  longest = LONGEST
): LoadErrorDescription {
  const raw = rawText(error)
  const generic = t('common.loadError.generic', 'Something went wrong. Try again.')
  if (!raw) {
    return { message: generic, details: null }
  }
  const unreachable = unreachableText(raw, t)
  if (unreachable) {
    return { message: unreachable, details: raw }
  }
  const known = knownErrorText(raw, t)
  if (known || isRaw(raw, longest)) {
    return { message: missingMethodText(error, t) ?? known ?? generic, details: raw }
  }
  return { message: raw, details: null }
}
