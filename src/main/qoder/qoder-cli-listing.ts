import { join, posix, win32 } from 'node:path'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'

// Both Qoder CLI lines print and install the same way, only their names differ.
const PARENTHESIZED_MODEL_LINE = /^(.*\S)\s+\(([^()\s]+)\)$/
const HEADER_RULE = /^-+$/
const TRAILING_PUNCTUATION = /[:.,;]$/

function parseQoderModelLine(rawLine: string): { id: string; label: string } | null {
  const line = stripAnsiEscapeSequences(rawLine).trim()
  if (!line || line === 'MODEL' || HEADER_RULE.test(line)) {
    return null
  }
  const match = PARENTHESIZED_MODEL_LINE.exec(line)
  if (match) {
    const label = match[1].trim()
    const id = match[2]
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

/** Parses `--list-models` rows (`Display Name (model-id)` or bare `model-id`). */
export function parseQoderModelListing(stdout: string): AgentSessionModelOption[] {
  const models = new Map<string, AgentSessionModelOption>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parsed = parseQoderModelLine(rawLine)
    if (!parsed || models.has(parsed.id)) {
      continue
    }
    models.set(parsed.id, {
      id: parsed.id,
      label: parsed.label,
      isDefault: parsed.id.toLowerCase() === 'auto',
      efforts: [],
      // `--list-models` omits reasoning effort options; live chats establish them.
      effortsKnown: false
    })
  }
  return [...models.values()]
}

export function resolveQoderConfigDirectory(
  env: Readonly<Record<string, string>>,
  homePath: string,
  configDirName: string,
  configDirEnvVar: string
): string {
  const configured = env[configDirEnvVar]?.trim()
  return configured ? configured : join(homePath, configDirName)
}

/** Where a Qoder CLI installs itself; the China line uses `qoderclicn` under `.qoder-cn`. */
export function qoderCliInstallDirectories(input: {
  homePath: string
  configDirName: string
  commandName: string
  platform?: NodeJS.Platform
}): string[] {
  if (input.platform === 'win32') {
    const configDir = win32.join(input.homePath, input.configDirName)
    return [
      win32.join(configDir, 'bin', input.commandName),
      win32.join(configDir, 'bin'),
      win32.join(configDir, 'entry')
    ]
  }
  const configDir = posix.join(input.homePath, input.configDirName)
  return [
    posix.join(input.homePath, '.local', 'bin'),
    posix.join(configDir, 'bin'),
    posix.join(configDir, 'entry')
  ]
}
