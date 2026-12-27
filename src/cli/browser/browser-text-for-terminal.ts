import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { terminalSafe } from '#shared/terminal/output/terminal-safe-text'

const JSON_CONTROLS = /[\u007f-\u009f]/g

/** JSON leaves these controls as they are. Cutting out a control sequence could take a closing quote or brace along. */
export function escapeJsonControls(json: string): string {
  return json.replaceAll(
    JSON_CONTROLS,
    (control) => `\\u${control.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

/** For text that may be JSON: some hosts send values already serialized. */
export function escapeControlsIfJson(text: string): string {
  const escaped = escapeJsonControls(text)
  return escaped !== text && isJson(text) ? escaped : text
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** Pages choose much of what browser commands print, which can carry terminal controls. */
export function browserTextForTerminal(text: string): string {
  // Line by line, so that a control string left open in one line cannot swallow the next ones.
  // A bare carriage return would let a line overwrite itself, so it becomes a line break.
  return text
    .split(/\n|\r(?!\n)/)
    .map(terminalSafe)
    .join('\n')
}

/** For a field that holds one URL, not for text around URLs. Hosts do not validate every field. */
export function browserUrlForDisplay<T extends string | undefined>(url: T): T | string {
  return typeof url === 'string' ? redactKagiSessionToken(url) : url
}
