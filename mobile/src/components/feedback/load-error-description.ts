import type { Translate } from '../../i18n/mobile-i18n'

type LoadErrorDescription = {
  message: string
  /** Raw host or transport text, shown only behind a Details disclosure. */
  details: string | null
}

const TRANSPORT_FAILURE =
  /\bE(CONNRESET|CONNREFUSED|TIMEDOUT|PIPE|NOTFOUND|HOSTUNREACH)\b|socket|connection (closed|lost|reset)|timed out|^not connected\b/i
// Text for a log, not a sentence a person can act on.
const RAW_TEXT = [
  // Stack frames, Node tags and system errors ("EACCES: …").
  /\n|\bat \S+ \(|\(node:|^E[A-Z]{3,}\b/,
  /^(fatal|error):/i,
  // RPC codes and method names ("Unknown method: git.history").
  /\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+ failed\b/,
  /\bmethod:? \S+\.\S|\([a-z]+\.[a-z]+[A-Z]\w*\)/,
  // Absolute paths, but not the ones in a link.
  /(^|[\s'"(`])(\/[^\s/'"]+){2,}|\b[A-Z]:\\/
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

/** Turns a load failure into one translated sentence, keeping raw text for Details. */
export function describeLoadError(
  error: unknown,
  t: Translate,
  longest = 160
): LoadErrorDescription {
  const raw = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  ).trim()
  const generic = t('common.loadError.generic', 'Something went wrong. Try again.')
  if (!raw) {
    return { message: generic, details: null }
  }
  if (TRANSPORT_FAILURE.test(raw)) {
    return {
      message: t('common.loadError.unreachable', "Couldn't reach your computer. Try again."),
      details: raw
    }
  }
  if (raw.length > longest || RAW_TEXT.some((pattern) => pattern.test(raw))) {
    const code = /^E[A-Z]+\b/.exec(raw)?.[0]
    return { message: systemErrorMessage(code, t) ?? generic, details: raw }
  }
  return { message: raw, details: null }
}
