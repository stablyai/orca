import type { PanelVerb } from './contract'

const TAIL_CHARS = 2_000
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g')

/** What the view shows for a script that broke: how it ended and the end of what it printed. */
export type PanelFailure = { verb: PanelVerb; reason: string; stderr: string; stdout: string }

export type PanelOutcomeListener = (
  name: string,
  verb: PanelVerb,
  failure: PanelFailure | null
) => void

// The tail is kept because a script's last lines name the error.
export const plainTail = (text: string, chars = TAIL_CHARS): string =>
  text.replace(ANSI_PATTERN, '').trim().slice(-chars)

export function panelFailure(
  verb: PanelVerb,
  reason: string,
  output: { stdout: string; stderr: string }
): PanelFailure {
  return {
    verb,
    reason: reason.replace(`--${verb}: `, ''),
    stderr: plainTail(output.stderr),
    stdout: plainTail(output.stdout)
  }
}
