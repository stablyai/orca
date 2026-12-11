import { toBrowserPasswordOrigin } from './browser-password-origin'

export type BrowserPasswordCsvRow = {
  url: string
  username: string
  password: string
  note: string
  name: string
}

export type BrowserPasswordCsvParseError =
  | 'too-large'
  | 'too-many-rows'
  | 'missing-columns'
  | 'malformed-csv'

export type BrowserPasswordCsvParseResult = {
  rows: BrowserPasswordCsvRow[]
  /**
   * Rows over a field-length limit or with text after a closing quote.
   * URL and password validity is judged by the store on import.
   */
  invalid: number
  error?: BrowserPasswordCsvParseError
}

export const BROWSER_PASSWORD_CSV_MAX_BYTES = 1024 * 1024
export const BROWSER_PASSWORD_CSV_MAX_ROWS = 3000
const MAX_URL_LENGTH = 2048
const MAX_FIELD_LENGTH = 1000

type CsvColumn = keyof BrowserPasswordCsvRow

// Covers Chrome, Edge, Firefox, Safari, 1Password, Bitwarden, LastPass, Dashlane and Proton Pass exports.
const HEADER_ALIASES: Record<CsvColumn, readonly string[]> = {
  url: ['url', 'website', 'origin', 'hostname', 'login_uri', 'login url'],
  username: ['username', 'user', 'login', 'account', 'login_username', 'email'],
  password: ['password', 'login_password'],
  note: ['note', 'notes', 'comment', 'comments', 'extra'],
  name: ['name', 'title']
}

const COLUMNS: readonly CsvColumn[] = ['url', 'username', 'password', 'note', 'name']
const HTTP_SCHEME = /^https?:[/\\]*/i
const NEXT_SCHEME_URL = /,(?=\s*[a-z][a-z\d+.-]*:\/\/)/gi
const COMPLETE_HOST = /^(?:\[[0-9a-f:.]+\]|localhost|[^.\s@:/?#\\,]+\.[^/\s@:?#\\,]+)$/i
const NON_HIERARCHICAL_SCHEME =
  /^(?:mailto|ssh|otpauth|sip|sips|xmpp|acct|tel|sms|urn|news|data|javascript|about|cid|mid|im|pres|geo|magnet|bitcoin):/i

function isCompleteHostPort(value: string): boolean {
  if (COMPLETE_HOST.test(value.replace(/:\d{1,5}$/, ''))) {
    return true
  }
  // Normalize percent-encoded/IDNA dot forms (e.g. `evil%2ecom`) so ambiguity checks cannot be bypassed.
  if (!value.includes('%') && !/[\u0080-\uffff]/.test(value)) {
    return false
  }
  const parsed = URL.parse(`https://${value}`)
  return (
    parsed !== null &&
    parsed.pathname === '/' &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    COMPLETE_HOST.test(parsed.hostname)
  )
}

function firstNonEmptySegment(value: string, start: number): string | undefined {
  let pos = start
  while (pos < value.length) {
    const next = value.indexOf(',', pos)
    const end = next === -1 ? value.length : next
    const trimmed = value.slice(pos, end).trim()
    if (trimmed.length > 0) {
      return trimmed
    }
    if (next === -1) {
      break
    }
    pos = next + 1
  }
  return undefined
}

function isLaterAuthorityItem(authority: string, rest: string, afterComma: number): boolean {
  if (/^[\s,]*$/.test(rest.slice(afterComma))) {
    return true
  }
  const nextChar = authority[afterComma]
  if (nextChar !== undefined && /\s/.test(nextChar)) {
    return true
  }
  const nextItem = firstNonEmptySegment(authority, afterComma)
  return (
    nextItem !== undefined &&
    (isCompleteHostPort(nextItem) || NON_HIERARCHICAL_SCHEME.test(nextItem))
  )
}

function trimHttpAuthorityComma(candidate: string): string | null {
  const schemeMatch = HTTP_SCHEME.exec(candidate)
  if (!schemeMatch) {
    return candidate
  }
  const schemeLength = schemeMatch[0].length
  const rest = candidate.slice(schemeLength)
  const pathStart = rest.search(/[/?#\\]/)
  const authority = pathStart === -1 ? rest : rest.slice(0, pathStart)
  const firstComma = authority.indexOf(',')
  if (firstComma === -1) {
    return candidate
  }
  const lastAt = authority.lastIndexOf('@')
  if (lastAt !== -1 && firstComma < lastAt) {
    // Raw whitespace cannot survive WHATWG userinfo serialization (`%20`), so `, ` is unambiguously a
    // Proton Pass separator; any non-whitespace comma after a complete host before `@` fails closed.
    let prevComma = -1
    let prevAt = -1
    for (
      let comma = firstComma;
      comma !== -1 && comma < lastAt;
      comma = authority.indexOf(',', comma + 1)
    ) {
      const atInSlice = authority.slice(prevComma + 1, comma).lastIndexOf('@')
      if (atInSlice !== -1) {
        prevAt = prevComma + 1 + atInSlice
      }
      if (prevComma <= prevAt) {
        const host = authority.slice(prevAt + 1, comma).trimEnd()
        if (isCompleteHostPort(host)) {
          const nextChar = authority[comma + 1]
          if (nextChar !== undefined && /\s/.test(nextChar)) {
            return candidate.slice(0, schemeLength + comma).trimEnd()
          }
          return null
        }
      }
      prevComma = comma
    }
  }
  const hostStart = lastAt + 1
  const hostComma = authority.indexOf(',', hostStart)
  if (hostComma !== -1) {
    const beforeHost = authority.slice(hostStart, hostComma).trimEnd()
    if (isCompleteHostPort(beforeHost) && isLaterAuthorityItem(authority, rest, hostComma + 1)) {
      return candidate.slice(0, schemeLength + hostComma).trimEnd()
    }
    // Untrimmed comma in the host is always rejected by `parseWebUrl`; skip parsing this segment.
    return ''
  }
  return candidate
}

function resolveCandidateUrl(raw: string): string | null {
  // WHATWG `URL.parse` strips ASCII tabs and newlines everywhere; match it before authority checks.
  const candidate = /[\t\r\n]/.test(raw) ? raw.replace(/[\t\r\n]+/g, '') : raw
  if (!HTTP_SCHEME.test(candidate)) {
    return ''
  }
  const cleaned = trimHttpAuthorityComma(candidate)
  if (cleaned === null) {
    return null
  }
  return cleaned.length > 0 && toBrowserPasswordOrigin(cleaned) !== null ? cleaned : ''
}

/** Bitwarden and Proton Pass join multiple URIs with `,` or `, `; pick the first valid http(s) URL. */
function extractFirstWebUrl(cell: string): string {
  if (!cell.includes(',')) {
    return cell
  }
  let start = 0
  for (const match of cell.matchAll(NEXT_SCHEME_URL)) {
    const resolved = resolveCandidateUrl(cell.slice(start, match.index).trim())
    if (resolved === null) {
      return ''
    }
    if (resolved.length > 0) {
      return resolved
    }
    start = match.index + 1
  }
  return resolveCandidateUrl(cell.slice(start).trim()) ?? ''
}

/**
 * RFC 4180 records: quoted fields, doubled quotes, embedded newlines, CRLF or LF.
 * A null record had text after a closing quote on one line; only that record is unreadable.
 * Returns null for an unclosed quote or a multi-line quoted field followed by text: either means
 * a stray quote may have swallowed later rows.
 */
function parseCsvRecords(text: string): (string[] | null)[] | null {
  const records: (string[] | null)[] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  let unreadable = false
  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        // Padding after a closing quote is dropped; any other text means a stray quote.
        let next = i + 1
        while (text[next] === ' ' || text[next] === '\t') {
          next += 1
        }
        quoted = false
        if (next < text.length && !',\r\n'.includes(text[next])) {
          if (field.includes('\n') || field.includes('\r')) {
            return null
          }
          unreadable = true
          i += 1
          continue
        }
        i = next
        continue
      } else {
        field += char
      }
      i += 1
      continue
    }
    if (char === '"' && field.length === 0) {
      quoted = true
    } else if (char === ',') {
      record.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      record.push(field)
      records.push(unreadable ? null : record)
      record = []
      field = ''
      unreadable = false
      if (char === '\r' && text[i + 1] === '\n') {
        i += 1
      }
    } else {
      field += char
    }
    i += 1
  }
  if (quoted) {
    return null
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field)
    records.push(unreadable ? null : record)
  }
  // A blank line parses as one empty field; it is not a row.
  return records.filter((r) => r === null || r.length > 1 || r[0] !== '')
}

function resolveColumnIndexes(normalized: string[]): Partial<Record<CsvColumn, number>> {
  const indexes: Partial<Record<CsvColumn, number>> = {}
  for (const column of COLUMNS) {
    // Alias order is priority: Proton Pass has both `email` and a later `username` column.
    for (const alias of HEADER_ALIASES[column]) {
      const index = normalized.indexOf(alias)
      if (index !== -1) {
        indexes[column] = index
        break
      }
    }
  }
  return indexes
}

function exceedsLimits(row: BrowserPasswordCsvRow): boolean {
  return (
    row.url.length > MAX_URL_LENGTH ||
    row.username.length > MAX_FIELD_LENGTH ||
    row.password.length > MAX_FIELD_LENGTH ||
    row.note.length > MAX_FIELD_LENGTH
  )
}

export function parseBrowserPasswordCsv(text: string): BrowserPasswordCsvParseResult {
  if (Buffer.byteLength(text, 'utf8') > BROWSER_PASSWORD_CSV_MAX_BYTES) {
    return { rows: [], invalid: 0, error: 'too-large' }
  }
  const records = parseCsvRecords(text.startsWith('﻿') ? text.slice(1) : text)
  if (!records) {
    return { rows: [], invalid: 0, error: 'malformed-csv' }
  }
  const [header, ...dataRecords] = records
  const normalizedHeader = (header ?? []).map((h) => h.trim().toLowerCase())
  const indexes = resolveColumnIndexes(normalizedHeader)
  const emailIndex = normalizedHeader.indexOf('email')
  if (
    indexes.url === undefined ||
    indexes.username === undefined ||
    indexes.password === undefined
  ) {
    return { rows: [], invalid: 0, error: 'missing-columns' }
  }
  if (dataRecords.length > BROWSER_PASSWORD_CSV_MAX_ROWS) {
    return { rows: [], invalid: 0, error: 'too-many-rows' }
  }
  const cell = (record: string[], column: CsvColumn): string => {
    const index = indexes[column]
    return index === undefined ? '' : (record[index] ?? '')
  }
  const rows: BrowserPasswordCsvRow[] = []
  let invalid = 0
  for (const record of dataRecords) {
    if (!record) {
      invalid += 1
      continue
    }
    const row: BrowserPasswordCsvRow = {
      url: extractFirstWebUrl(cell(record, 'url').trim()),
      // Proton Pass leaves `username` empty when a login has only an email.
      username: cell(record, 'username') || (record[emailIndex] ?? ''),
      password: cell(record, 'password'),
      note: cell(record, 'note'),
      name: cell(record, 'name')
    }
    if (exceedsLimits(row)) {
      invalid += 1
    } else {
      rows.push(row)
    }
  }
  return { rows, invalid }
}
