// Parse `agy acp` glog retry lines (`Run: attempt N failed (...), retrying in <Go duration>`).

const MAX_LOG_LINE_CHARS = 8_192
const RUN_RETRY_MARKER = 'Run: attempt '
const RETRYING_IN_SEPARATOR = '), retrying in '
const FAILED_OPEN_MARKER = ' failed ('

const GO_DURATION_PART = /^(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/
const GO_DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000
}

const HTTP_STATUS_PATTERN = /\b(?:HTTP|code|Error|status)\s+(\d{3})\b/i
const GRPC_STATUS_PATTERN =
  /\b(UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|INTERNAL|ABORTED)\b/
const TRANSPORT_PREFIX = /^transport error \([^)]*\):\s*/i
const DUPLICATED_CODE_SUFFIX = /:\s*[A-Z_]+ \(code \d{3}\):\s*/

export type AntigravityRetryLogEntry = {
  attempt: number
  delayMs: number
  status?: number
  error?: string
  rawMessage?: string
}

/** Parse Go's `time.Duration.String()` (e.g. `4s`, `5.868s`, `1m0.722s`, `500ms`) into ms. */
export function parseGoDurationMs(raw: string): number | undefined {
  let rest = raw.trim()
  if (!rest || rest.length > 64) {
    return undefined
  }
  let totalMs = 0
  let parts = 0
  while (rest.length > 0 && parts < 6) {
    const match = GO_DURATION_PART.exec(rest)
    if (!match) {
      return undefined
    }
    const amount = Number(match[1])
    const unitMs = GO_DURATION_UNIT_MS[match[2]]
    if (!Number.isFinite(amount) || unitMs === undefined) {
      return undefined
    }
    totalMs += amount * unitMs
    parts += 1
    rest = rest.slice(match[0].length)
  }
  if (rest.length > 0 || parts === 0 || !Number.isFinite(totalMs) || totalMs <= 0) {
    return undefined
  }
  return Math.round(totalMs)
}

function summarizeRetryError(errorText: string, status: number | undefined): string | undefined {
  const stripped = errorText.replace(TRANSPORT_PREFIX, '').trim()
  if (!stripped) {
    return undefined
  }
  // agy often wraps the same sentence twice (`<msg>: UNAVAILABLE (code 503): <msg>`).
  const dupIdx = stripped.search(DUPLICATED_CODE_SUFFIX)
  const concise = dupIdx > 0 ? stripped.slice(0, dupIdx).trim() : stripped
  if (!concise) {
    return undefined
  }
  return status !== undefined && !concise.includes(String(status))
    ? `HTTP ${status}: ${concise}`
    : concise
}

/** Parse one `acp-server-*.log` line into structured retry metadata, or null if not a retry line. */
export function parseAntigravityRetryLogLine(line: string): AntigravityRetryLogEntry | null {
  if (!line || line.length > MAX_LOG_LINE_CHARS) {
    return null
  }
  const markerIdx = line.indexOf(RUN_RETRY_MARKER)
  if (markerIdx === -1) {
    return null
  }
  const afterAttempt = markerIdx + RUN_RETRY_MARKER.length
  const failedIdx = line.indexOf(FAILED_OPEN_MARKER, afterAttempt)
  if (failedIdx === -1) {
    return null
  }
  const attemptStr = line.slice(afterAttempt, failedIdx)
  if (!/^\d{1,4}$/.test(attemptStr)) {
    return null
  }
  const attempt = Number(attemptStr)
  if (!Number.isInteger(attempt) || attempt <= 0) {
    return null
  }
  const retryIdx = line.lastIndexOf(RETRYING_IN_SEPARATOR)
  if (retryIdx === -1 || retryIdx < failedIdx + FAILED_OPEN_MARKER.length) {
    return null
  }
  const errorText = line.slice(failedIdx + FAILED_OPEN_MARKER.length, retryIdx).trim()
  const durationToken = line
    .slice(retryIdx + RETRYING_IN_SEPARATOR.length)
    .trim()
    .split(/\s+/, 1)[0]
  const delayMs = parseGoDurationMs(durationToken ?? '')
  if (delayMs === undefined) {
    return null
  }
  const statusMatch = HTTP_STATUS_PATTERN.exec(errorText)
  const parsedStatus = statusMatch ? Number(statusMatch[1]) : undefined
  const status =
    parsedStatus !== undefined && parsedStatus >= 400 && parsedStatus <= 599
      ? parsedStatus
      : undefined
  const grpcMatch = GRPC_STATUS_PATTERN.exec(errorText)
  const error = grpcMatch?.[1]
  const rawMessage = summarizeRetryError(errorText, status)
  return {
    attempt,
    delayMs,
    ...(status !== undefined ? { status } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(rawMessage !== undefined ? { rawMessage } : {})
  }
}
