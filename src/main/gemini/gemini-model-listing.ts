import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'

// 0.67.0+ (below minimumVersions 0.68.0) lists models with `--list-models -o json`, session-free.
export const GEMINI_MODEL_LISTING_ARGS = ['--list-models', '-o', 'json'] as const

function parseJsonArray(stdout: string): unknown[] | null {
  const cleaned = stripAnsiEscapeSequences(stdout).trim()
  if (!cleaned) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(cleaned)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    // Warnings or update notices can precede the outermost JSON array on stdout.
    const start = cleaned.indexOf('[')
    const end = cleaned.lastIndexOf(']')
    if (start === -1 || end <= start) {
      return null
    }
    try {
      const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1))
      return Array.isArray(parsed) ? parsed : null
    } catch {
      return null
    }
  }
}

function readTrimmedField(row: object, key: string): string {
  if (!(key in row)) {
    return ''
  }
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'string' ? value.trim() : ''
}

/** Parses `gemini --list-models -o json` rows into session model options. */
export function parseGeminiModelListing(stdout: string): AgentSessionModelOption[] {
  const rows = parseJsonArray(stdout)
  if (!rows) {
    return []
  }
  const models = new Map<string, AgentSessionModelOption>()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      continue
    }
    const id = readTrimmedField(row, 'modelId') || readTrimmedField(row, 'id')
    if (!id || id.startsWith('-') || /\s/.test(id) || models.has(id)) {
      continue
    }
    const label = readTrimmedField(row, 'displayName') || readTrimmedField(row, 'name') || id
    const description = readTrimmedField(row, 'description')
    models.set(id, {
      id,
      label,
      ...(description ? { description } : {}),
      isDefault: false,
      efforts: [],
      // `--list-models` omits reasoning effort options; live chats establish them if any.
      effortsKnown: false
    })
  }
  return [...models.values()]
}
