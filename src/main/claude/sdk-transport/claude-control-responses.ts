import { assertJsonTextStructureWithinLimits } from '../../../shared/json-stream/json-text-structure-limit'
import { withoutTerminalEscapePrefix } from '../../../shared/json-stream/terminal-escape-prefix'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const CONTROL_JSON_LIMITS = { structuralTokens: 64 * 1024, nestingDepth: 16 } as const

export function readClaudeControlResponses(
  stdout: string,
  settled?: (requestId: string) => void,
  commandsChanged?: (commands: unknown[]) => void
): Map<string, unknown> {
  const responses = new Map<string, unknown>()
  for (const output of stdout.split(/\r?\n/)) {
    const line = withoutTerminalEscapePrefix(output)
    if (
      !line.trimStart().startsWith('{') ||
      (!line.includes('request_id') && !(commandsChanged && line.includes('commands_changed')))
    ) {
      continue
    }
    try {
      assertJsonTextStructureWithinLimits(line, CONTROL_JSON_LIMITS)
      const frame: unknown = JSON.parse(line)
      if (!isPlainRecord(frame)) {
        continue
      }
      if (
        frame.type === 'system' &&
        frame.subtype === 'commands_changed' &&
        Array.isArray(frame.commands)
      ) {
        commandsChanged?.(frame.commands)
      }
      if (!isPlainRecord(frame.response)) {
        continue
      }
      const response = frame.response
      if (
        (response.subtype === 'success' || response.subtype === 'error') &&
        typeof response.request_id === 'string'
      ) {
        settled?.(response.request_id)
      }
      if (response.subtype === 'success' && typeof response.request_id === 'string') {
        responses.set(response.request_id, response.response)
      }
    } catch {
      // Diagnostics and incomplete frames establish no control facts.
    }
  }
  return responses
}
