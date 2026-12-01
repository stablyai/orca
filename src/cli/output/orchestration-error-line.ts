import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'

// Agents that read only stderr, or pipe stdout through tail, must still see the failure.
// Host text can carry ESC or CR; escape it so the line cannot rewrite the caller's terminal.
export function formatOrchestrationErrorLine(
  code: string,
  message: string,
  level: 'error' | 'warning' = 'error'
): string {
  const firstLine = message.split(/\r?\n/)[0] ?? ''
  return `${level}: ${escapeTerminalControlCharacters(code, true)}: ${escapeTerminalControlCharacters(firstLine, true)}`
}
