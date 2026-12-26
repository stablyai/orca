import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'

export type GlabApiResponse = {
  body: string
  headers: Record<string, string>
  status?: number
}

const HTTP_STATUS_LINE_RE = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:[ \t][^\r\n]*)?(?:\r?\n|$)/i

/** @internal - exported for tests through gl-utils. */
export function parseGlabApiResponse(stdout: string): GlabApiResponse {
  // Advance past proxy CONNECT, 1xx, and redirect header blocks so headers, status, and body match the final response.
  let cursor = 0
  let headers: Record<string, string> = {}
  let status: number | undefined
  while (cursor < stdout.length) {
    const statusMatch = HTTP_STATUS_LINE_RE.exec(stdout.slice(cursor))
    if (!statusMatch) {
      break
    }
    const separator = findHeaderBodySeparator(stdout, cursor)
    if (!separator) {
      break
    }
    const nextHeaders: Record<string, string> = {}
    const lines = stdout.slice(cursor, separator.index).split(/\r?\n/)
    for (const line of lines.slice(1)) {
      const m = line.match(/^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/)
      if (m) {
        nextHeaders[m[1].toLowerCase()] = m[2].trim()
      }
    }
    headers = nextHeaders
    status = Number(statusMatch[1])
    cursor = separator.bodyStart
  }
  return status === undefined
    ? { body: stdout, headers }
    : { body: stdout.slice(cursor), headers, status }
}

/** A GitLab pagination header, or undefined when absent, unparseable, or below `minimum`. */
export function parseGlabPaginationHeader(
  value: string | undefined,
  minimum: number
): number | undefined {
  const count = value?.trim()
  if (!count || !/^\d+$/.test(count)) {
    return undefined
  }
  const parsed = Number(count)
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : undefined
}

/** A non-list body carrying no GitLab error text — opaque data, so there is nothing to classify. */
export class GlabNonListResponseError extends Error {}

// Bound diagnostics before multi-megabyte proxy bodies reach the error banner.
const REPORTED_PAYLOAD_LIMIT = 300

/** glab can exit 0 with an error object or proxy wrapper; distinguish it from a valid list before mapping. */
export function parseGlabJsonList<T>(payload: string): T[] {
  const parsed: unknown = JSON.parse(payload)
  if (Array.isArray(parsed)) {
    return parsed as T[]
  }
  const reported = gitlabErrorText(parsed)
  if (reported) {
    throw new Error(`GitLab returned an error: ${reported}`)
  }
  // Slice original bytes without serializing a multi-megabyte parsed object for its preview.
  throw new GlabNonListResponseError(
    `GitLab returned a non-list response: ${sliceAtCodeUnitLimit(payload.trim(), REPORTED_PAYLOAD_LIMIT)}`
  )
}

/** GitLab reports API failures as `{ message }` or `{ error }`; anything else is opaque data. */
function gitlabErrorText(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const { message, error } = parsed as { message?: unknown; error?: unknown }
  for (const value of [message, error]) {
    if (typeof value === 'string' && value.trim()) {
      return sliceAtCodeUnitLimit(value.trim(), REPORTED_PAYLOAD_LIMIT)
    }
  }
  return null
}

function findHeaderBodySeparator(
  stdout: string,
  startIndex = 0
): { index: number; bodyStart: number } | null {
  let lineStart = startIndex
  for (let index = startIndex; index < stdout.length; index++) {
    const code = stdout.charCodeAt(index)
    if (code !== 10 && code !== 13) {
      continue
    }

    const lineEnd = index
    const nextLineStart =
      stdout.charCodeAt(index) === 13 && stdout.charCodeAt(index + 1) === 10 ? index + 2 : index + 1
    if (lineEnd === lineStart) {
      return { index: lineStart, bodyStart: nextLineStart }
    }
    lineStart = nextLineStart
    index = nextLineStart - 1
  }
  return null
}
