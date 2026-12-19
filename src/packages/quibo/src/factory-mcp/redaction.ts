const REDACTED = '[redacted]'
const TRUNCATED = '…[truncated]'

// Best effort: a secret with no recognisable shape or label passes.
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|(?![\s\S]))/g, REDACTED],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"']+@/gi, `$1${REDACTED}@`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bxox[baprsoe]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, REDACTED],
  [
    /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|[_-]pass|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|dsn)[A-Za-z0-9_.-]*["']?\s*[=:]\s*["']?)(?!\[redacted\])[^\s"',;&]+/gi,
    `$1${REDACTED}`
  ]
]

export function redactSecrets(value: string): string {
  return PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), value)
}

/** Redacts the whole value first: cutting first could leave half a token unrecognised. */
export function scrubText(value: string, maxLength: number): string {
  const clean = redactSecrets(value)
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}${TRUNCATED}` : clean
}

/** Scrubs every string in a response, so no source field can skip redaction. */
export function scrubDeep<T>(value: T, maxLength?: number): T
export function scrubDeep(value: unknown, maxLength = 4000): unknown {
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
