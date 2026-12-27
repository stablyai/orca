import { redactKagiSessionTokensInText } from '#shared/browser/navigation/kagi-token-text'
import { terminalSafe } from '#shared/terminal/output/terminal-safe-text'

/** Pages choose much of what browser commands print, which can carry terminal controls and Orca's Kagi token. */
export function browserTextForTerminal(text: string): string {
  // Line by line, so that a control string left open in one line cannot swallow the next ones.
  // A bare carriage return would let a line overwrite itself, so it becomes a line break.
  const safeText = text
    .split(/\n|\r(?!\n)/)
    .map(terminalSafe)
    .join('\n')
  return redactKagiSessionTokensInText(safeText)
}
