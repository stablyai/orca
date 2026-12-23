// Kept identical in src/packages/quibo/src/redaction.ts, as neither package may import the other;
// config/scripts/quibo-redaction-copies.test.mjs compares them.
const REDACTED = '[redacted]'
const TRUNCATED = '…[truncated]'

/** Shapes that are a credential wherever they appear. Best effort: other secrets pass. */
const SHAPES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|(?![\s\S]))/g, REDACTED],
  // `git@` is a user name in every ssh remote, not a credential.
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?!git@)[^\s/?#@"']+@/gi, `$1${REDACTED}@`],
  [/\bBearer\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/(\bAuthorization["']?\s*:\s*["']?(?:Basic|Token)\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED}`],
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/(?<![A-Za-z0-9])(?:glpat-|npm_|ntn_|PMAK-|qbm_|qbs_)[A-Za-z0-9_-]{20,}/g, REDACTED],
  // A digit is required, so a long hyphenated name that starts with `sk-` stays.
  [/(?<![A-Za-z0-9-])sk-(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/(?<![A-Za-z0-9])[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, REDACTED],
  [/(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g, REDACTED],
  [/(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g, REDACTED],
  [/(?<![A-Za-z0-9])xox[a-z]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/(\bhooks\.slack\.com\/services\/)[A-Za-z0-9/]+/g, `$1${REDACTED}`],
  [/(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, REDACTED]
]

const LABELLED =
  /(?<![\w.-])([\w.-]{0,80}?(?:pass(?:word|wd|phrase)|[_-]pass|[_-]pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|dsn|_key)[\w-]{0,40})(\\?["'`]?)(\s{0,4}[=:]\s{0,4})(\\"(?:[^"\\\r\n]|\\(?!"))*\\"|"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'`,;&\\]+)/gi
const OPTION =
  /(?<![\w-])(--?[\w-]{0,40}(?:password|passwd|secret|token|api-?key)\s+)(?!-|\[redacted\])(?=[^\s"']*\d)[^\s"']{6,}/gi

/** `TOKEN_FILE`, `secretNames`: about a secret, without holding one. */
const ABOUT = /(?:file|path|dir|names?|count|type|limit|budget|expires(?:[_-]?(?:at|in))?)$/i
const NOT_A_VALUE =
  /^(?:\[redacted\].*|[$<{([*%].*|process\.env\b.*|os\.environ\b.*|import\.meta\b.*|[\w.$]+\(.*|true|false|null|none|nil|undefined|string|number|boolean|unknown|any)$/i

function redactLabelled(
  whole: string,
  name: string,
  quote: string,
  separator: string,
  raw: string
): string {
  const mark = /^(?:\\"|"|')/.exec(raw)?.[0] ?? ''
  const value = mark ? raw.slice(mark.length, -mark.length) : raw
  const assigned = separator === '='
  if (!value || ABOUT.test(name) || NOT_A_VALUE.test(value)) {
    return whole
  }
  // Token counts, unlike a password, are plain numbers.
  if (/^[\d.,]+$/.test(value) && !/pass|pwd/i.test(name)) {
    return whole
  }
  // `_KEY` is also a word for ids and caches, so it counts only the way a shell variable is written.
  const strong = /pass|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|dsn/i.test(name)
  if (!strong && !(assigned && /^[A-Z][A-Z0-9_]*$/.test(name))) {
    return whole
  }
  // "Password: required" is a sentence; a value is assigned, quoted, or has a digit in it.
  return assigned || mark || /\d/.test(value)
    ? `${name}${quote}${separator}${mark}${REDACTED}${mark}`
    : whole
}

const BLOB = /https?:\/\/[^\s?#"'<>]+|(?:\b(?:sha\d{1,3}|h1):)?[A-Za-z0-9+/_-]{40,}={0,2}/gi
const PUBLIC_DIGEST = /^(?:https?:|sha(?:1|224|256|384|512)[-:]|h1:)/i

/** Random base64 changes between upper case, lower case and digits far more often than names do. */
function redactBlob(run: string): string {
  if (PUBLIC_DIGEST.test(run) || !/[a-z]/.test(run) || !/[A-Z]/.test(run) || !/\d/.test(run)) {
    return run
  }
  let pairs = 0
  let changes = 0
  let before = ''
  for (const char of run) {
    const kind = /[a-z]/.test(char) ? 'a' : /[A-Z]/.test(char) ? 'A' : /\d/.test(char) ? '0' : ''
    if (kind && before) {
      pairs++
      changes += kind === before ? 0 : 1
    }
    before = kind
  }
  return pairs >= 32 && changes / pairs >= 0.4 ? REDACTED : run
}

/**
 * Removes what looks like a secret from text before Quibo stores or returns it. Idempotent. Leaves
 * git SHAs, UUIDs, paths, links and package integrity hashes as they are.
 */
export function redactSecrets(value: string): string {
  return SHAPES.reduce((out, [pattern, to]) => out.replace(pattern, to), value)
    .replace(LABELLED, redactLabelled)
    .replace(OPTION, `$1${REDACTED}`)
    .replace(BLOB, redactBlob)
}

/** Redacts the whole value before truncating, so a cut cannot leave half a secret unmatched. */
export function scrubText(value: string, maxLength = 4_000): string {
  const clean = redactSecrets(value)
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}${TRUNCATED}` : clean
}

/** Every string in a JSON value, so no field can skip redaction. */
export function scrubDeep<T>(value: T, maxLength?: number): T
export function scrubDeep(value: unknown, maxLength = 4_000): unknown {
  if (typeof value === 'string') {
    return scrubText(value, maxLength)
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubDeep(item, maxLength))
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).map(([key, item]) => [key, scrubDeep(item, maxLength)])
    return Object.fromEntries(entries)
  }
  return value
}
