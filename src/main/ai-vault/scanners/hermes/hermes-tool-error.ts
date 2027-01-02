import { parseJsonObject } from '../../parsing/session-json-object'

// A terminal result's exit code can follow more output than we read. Check
// the whole JSON envelope here and decoded text blocks in looksLikeToolError.
export const SQL_TOOL_ERROR = `CASE WHEN m.role = 'tool' AND json_valid(m.content) AND json_type(m.content) = 'object' AND (
  json_type(m.content, '$.success') = 'false'
  OR json_type(m.content, '$.ok') = 'false'
  OR (json_type(m.content, '$.error') = 'text' AND length(json_extract(m.content, '$.error')) > 0)
  OR (json_type(m.content, '$.exit_code') = 'integer' AND json_extract(m.content, '$.exit_code') != 0)
  OR (json_type(m.content, '$.exit_code') IS NULL AND json_type(m.content, '$.returncode') = 'integer'
      AND json_extract(m.content, '$.returncode') != 0)
) THEN 1 ELSE 0 END`

export function looksLikeToolError(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) {
    return false
  }
  const parsed = parseJsonObject(trimmed)
  if (!parsed) {
    return false
  }
  // Hermes ACP falls back to returncode only when exit_code is absent.
  const exitCode = 'exit_code' in parsed ? parsed.exit_code : parsed.returncode
  return (
    parsed.success === false ||
    parsed.ok === false ||
    (typeof parsed.error === 'string' && parsed.error.length > 0) ||
    (Number.isInteger(exitCode) && exitCode !== 0)
  )
}
