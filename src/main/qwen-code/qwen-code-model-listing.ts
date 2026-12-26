import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'

// Lists models without opening a session; only the 1.0.0 line has it (0.29.x rejects the flag).
export const QWEN_CODE_MODEL_LISTING_ARGS = ['--list-models'] as const
export const QWEN_CODE_MODEL_LISTING_MIN_VERSION = '1.0.0-0'

const PARENTHESIZED_MODEL_LINE = /^(.*\S)\s+\(([^()\s]+)\)$/
const HEADER_RULE = /^-+$/
const TRAILING_PUNCTUATION = /[:.,;]$/

function parseModelLine(rawLine: string): { id: string; label: string } | null {
  const line = stripAnsiEscapeSequences(rawLine).trim()
  if (!line || line === 'MODEL' || HEADER_RULE.test(line)) {
    return null
  }
  const match = PARENTHESIZED_MODEL_LINE.exec(line)
  if (match) {
    const label = match[1].trim()
    const id = match[2]
    // Qwen truncates >40-char keys with `…`, which ACP rejects; flag-like tokens are CLI errors.
    return id.startsWith('-') || id.endsWith('…') ? null : { id, label }
  }
  if (
    /\s/.test(line) ||
    line.startsWith('-') ||
    line.endsWith('…') ||
    TRAILING_PUNCTUATION.test(line)
  ) {
    return null
  }
  return { id: line, label: line }
}

/** Parses `qwen --list-models` rows (`Display Name (provider/model)` or bare `model-id`). */
export function parseQwenCodeModelListing(stdout: string): AgentSessionModelOption[] {
  const models = new Map<string, AgentSessionModelOption>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parsed = parseModelLine(rawLine)
    if (!parsed || models.has(parsed.id)) {
      continue
    }
    models.set(parsed.id, {
      id: parsed.id,
      label: parsed.label,
      isDefault: false,
      efforts: [],
      // `--list-models` omits reasoning effort options; live chats establish them.
      effortsKnown: false
    })
  }
  return [...models.values()]
}
