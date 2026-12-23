/**
 * Replaces every copy of a password `orca browser login` filled with `[redacted]` in what an agent
 * gets back from a browser command. After a fill the page or the agent can make the value visible
 * (a "show password" button, a page script copying it into text, the title, the console or a
 * request), so replies are scrubbed, not just field values blocked.
 *
 * A copy is found as written raw or in the encodings a reply can carry it in, each character in any
 * of them (mixed too): JSON escapes (`\"`, `\u0041`, nested JSON's doubled backslashes), URL
 * encoding (`%41`, `+` for a space), HTML references (`&amp;`, `&commat;`, `&#65;`, `&#x41;`), plus
 * base64 of the whole value. No electron import: the RPC dispatcher, which orcad bundles too, calls this.
 */
import { ellipsizeCodeUnits } from '../../shared/text/surrogate-safe-text-slice'
import { browserPasswordAgentFilledValues } from './browser-password-agent-filled-values'
import {
  HTML_NAMED_REFERENCES,
  HTML_NUMERIC_ALIASES
} from './browser-password-agent-html-references'

export const BROWSER_PASSWORD_REDACTED = '[redacted]'

// JSON inside JSON doubles the backslashes. At depth 0 to 3 a backslash is written as 1, 2, 4 or 8
// of them. A quote is escaped again at every depth, so its escape takes 0, 1, 3 or 7 (`\"`,
// `\\\"`). Any other escape (`\t`, `\u0041`) is written once and then only doubled: 0, 1, 2 or 4.
// A slash needs no escape, but some encoders write `\/` once or at every depth, so it takes either.
const JSON_DEPTHS = [0, 1, 2, 3]
// Shorter base64 runs could match unrelated text; a value Orca fills gives at least 10.
const MIN_BASE64_CORE = 8

const JSON_SHORT_ESCAPES: Record<string, string> = {
  '"': '"',
  '/': '/',
  '\b': 'b',
  '\f': 'f',
  '\n': 'n',
  '\r': 'r',
  '\t': 't'
}

// A reference ends at its `;`, or without one where no `;` follows (which it would have taken), so
// there is one way to read it.
const HTML_REFERENCE_END = '(?:;|(?!;))'

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
}

/** `ab` → `[aA][bB]`: hex digits and reference names are matched in either case. */
function anyCase(text: string): string {
  return [...text]
    .map((ch) =>
      ch.toLowerCase() === ch.toUpperCase() ? ch : `[${ch.toLowerCase()}${ch.toUpperCase()}]`
    )
    .join('')
}

function hex(value: number, width: number): string {
  return value.toString(16).padStart(width, '0')
}

function backslashes(count: number): string {
  return count === 1 ? '\\\\' : `\\\\{${count}}`
}

/**
 * A regex part matching one character as written raw or in any one encoding, in JSON nested
 * `depth` times. Each count of backslashes is exact and no form is the start of another, so the whole
 * pattern has one way to read any text and cannot backtrack beyond the value's length, however many
 * backslashes the value has.
 */
function characterPattern(ch: string, depth: number): string {
  const forms: string[] = []
  // Written once, then doubled at each depth above.
  const escape = depth > 0 ? backslashes(2 ** (depth - 1)) : null
  if (ch === '\\') {
    forms.push(backslashes(2 ** depth))
  } else {
    forms.push(escapeRegExp(ch))
    // JSON: a short escape.
    const short = JSON_SHORT_ESCAPES[ch]
    if (depth > 0 && short !== undefined) {
      const counts = new Set<number>()
      if (ch !== '"') {
        counts.add(2 ** (depth - 1))
      }
      if (ch === '"' || ch === '/') {
        // Escaped again at every depth.
        counts.add(2 ** depth - 1)
      }
      for (const count of counts) {
        forms.push(`${backslashes(count)}${escapeRegExp(short)}`)
      }
    }
  }
  // JSON: \uXXXX per UTF-16 unit (a surrogate pair for astral characters).
  if (escape) {
    let units = ''
    for (let i = 0; i < ch.length; i++) {
      units += `${escape}u${anyCase(hex(ch.charCodeAt(i), 4))}`
    }
    forms.push(units)
  }
  // URL: %XX per UTF-8 byte; a form encoder writes a space as +.
  forms.push([...Buffer.from(ch, 'utf8')].map((byte) => `%${anyCase(hex(byte, 2))}`).join(''))
  if (ch === ' ') {
    forms.push('\\+')
  }
  // HTML: named, decimal and hex references; leading zeros and a missing `;` still decode, and so
  // does the C1 number a Windows-1252 character has.
  const codePoint = ch.codePointAt(0) ?? 0
  const names = new Set((HTML_NAMED_REFERENCES[ch] ?? []).map((name) => anyCase(name)))
  for (const name of names) {
    forms.push(`&${name}${HTML_REFERENCE_END}`)
  }
  for (const number of [codePoint, HTML_NUMERIC_ALIASES.get(codePoint)]) {
    if (number !== undefined) {
      forms.push(
        `&#0*${number}${HTML_REFERENCE_END}`,
        `&#[xX]0*${anyCase(number.toString(16))}${HTML_REFERENCE_END}`
      )
    }
  }
  return `(?:${forms.join('|')})`
}

type ValuePatterns = { anyDepth: RegExp; depthZero: RegExp }

/**
 * The value at each JSON depth: a copy is read at one depth, its characters in any encodings.
 * `depthZero` is the first of those alone. Every deeper form only adds backslashes to it, so in
 * text without a backslash both find the same copies, and the one-depth pattern scans long text
 * (a screenshot's base64) several times faster.
 */
function valuePatterns(value: string): ValuePatterns {
  const characters = [...value]
  const depths = JSON_DEPTHS.map((depth) =>
    characters.map((ch) => characterPattern(ch, depth)).join('')
  )
  return {
    anyDepth: new RegExp(`(?:${depths.join('|')})`, 'g'),
    depthZero: new RegExp(depths[0], 'g')
  }
}

/** The base64 characters that depend only on the value, at each of the three byte alignments. */
function base64Cores(value: string): string[] {
  const bytes = Buffer.from(value, 'utf8')
  const cores: string[] = []
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64')
    const core = encoded.slice(
      Math.ceil((8 * offset) / 6),
      Math.floor((8 * (offset + bytes.length)) / 6)
    )
    if (core.length >= MIN_BASE64_CORE) {
      cores.push(core, core.replace(/\+/g, '-').replace(/\//g, '_'))
    }
  }
  return [...new Set(cores)]
}

type Matcher = { patterns: ValuePatterns[]; literals: string[] }

let cachedFor: readonly string[] | null = null
let cachedMatcher: Matcher = { patterns: [], literals: [] }

function matcherFor(values: readonly string[]): Matcher {
  if (values !== cachedFor) {
    const nonEmpty = values.filter((value) => value.length > 0)
    cachedMatcher = {
      patterns: nonEmpty.map(valuePatterns),
      literals: nonEmpty.flatMap(base64Cores)
    }
    cachedFor = values
  }
  return cachedMatcher
}

type Span = { start: number; end: number }

/** Every copy of every value in `text` replaced with `[redacted]`; overlapping copies become one. */
export function scrubBrowserPasswordText(
  text: string,
  values: readonly string[] = browserPasswordAgentFilledValues()
): string {
  if (values.length === 0 || text.length === 0) {
    return text
  }
  const { patterns, literals } = matcherFor(values)
  const hasBackslash = text.includes('\\')
  const spans: Span[] = []
  for (const { anyDepth, depthZero } of patterns) {
    const pattern = hasBackslash ? anyDepth : depthZero
    pattern.lastIndex = 0
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      spans.push({ start: match.index, end: match.index + match[0].length })
      // One character on, so a copy overlapping this one (a repeating value) is found too.
      pattern.lastIndex = match.index + 1
    }
  }
  for (const literal of literals) {
    for (let at = text.indexOf(literal); at !== -1; at = text.indexOf(literal, at + 1)) {
      spans.push({ start: at, end: at + literal.length })
    }
  }
  if (spans.length === 0) {
    return text
  }
  spans.sort((a, b) => a.start - b.start)
  let out = ''
  let at = 0
  for (let i = 0; i < spans.length;) {
    const { start } = spans[i]
    let { end } = spans[i]
    for (i++; i < spans.length && spans[i].start < end; i++) {
      end = Math.max(end, spans[i].end)
    }
    out += `${text.slice(at, start)}${BROWSER_PASSWORD_REDACTED}`
    at = end
  }
  return out + text.slice(at)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function scrubWalk(value: unknown, values: readonly string[], done: Map<object, unknown>): unknown {
  if (typeof value === 'string') {
    return scrubBrowserPasswordText(value, values)
  }
  // An all-digit password the page logged as a number would print as that number.
  if (typeof value === 'number' || typeof value === 'bigint') {
    const text = String(value)
    const scrubbed = scrubBrowserPasswordText(text, values)
    return scrubbed === text ? value : scrubbed
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  // An object met twice gets the same answer; one still being walked (a cycle) is left as it is.
  if (done.has(value)) {
    return done.get(value)
  }
  done.set(value, value)
  let next: unknown = value
  if (Array.isArray(value)) {
    let changed = false
    const entries = value.map((entry) => {
      const scrubbed = scrubWalk(entry, values, done)
      changed ||= scrubbed !== entry
      return scrubbed
    })
    next = changed ? entries : value
  } else if (isPlainObject(value)) {
    // Buffers, dates and class instances keep their shape; replies are plain JSON objects.
    let changed = false
    const entries: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      const scrubbedKey = scrubBrowserPasswordText(key, values)
      const scrubbed = scrubWalk(entry, values, done)
      changed ||= scrubbedKey !== key || scrubbed !== entry
      entries[scrubbedKey] = scrubbed
    }
    next = changed ? entries : value
  }
  done.set(value, next)
  return next
}

/**
 * `value` with every string in it (object keys too) scrubbed. Unchanged parts keep their identity,
 * and nothing is copied when no value was filled, so the common case costs one length check.
 */
export function scrubBrowserPasswordReply<T>(
  value: T,
  values: readonly string[] = browserPasswordAgentFilledValues()
): T {
  if (values.length === 0) {
    return value
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the walk keeps every array and object shape and only swaps a string for a string, or a number for one when it spells a filled password; replies are JSON, where that is still valid.
  return scrubWalk(value, values, new Map()) as T
}

/** `text` scrubbed, then cut to `max` code units: a password cut in half would no longer match. */
export function scrubThenEllipsize(text: string, max: number): string {
  return ellipsizeCodeUnits(scrubBrowserPasswordText(text), max)
}
