/** Best-effort token-shape redaction for text written by people and agents. */
const REDACTED = '[redacted]'
const TRUNCATED = '…[truncated]'
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|(?![\s\S]))/g, REDACTED],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"']+@/gi, `$1${REDACTED}@`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/\bqbm_[A-Za-z0-9_-]{20,}/g, REDACTED],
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

/** Redacts the whole value before truncating, so a cut cannot leave half a secret unmatched. */
export function scrubText(value: string, maxLength = 4_000): string {
  const clean = PATTERNS.reduce((out, [pattern, to]) => out.replace(pattern, to), value)
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}${TRUNCATED}` : clean
}
