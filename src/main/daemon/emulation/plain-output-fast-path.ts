import type { Terminal } from '@xterm/headless'

type GroundRunCore = { _core?: { _inputHandler?: { enableGroundRun?: () => void } } }

/** Turns on the vendored xterm's single loop for plain text and common colors; false if this xterm lacks it. */
export function enablePlainOutputFastPath(terminal: Terminal): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every private field is read behind an optional check.
  const input = (terminal as unknown as GroundRunCore)._core?._inputHandler
  if (typeof input?.enableGroundRun !== 'function') {
    return false
  }
  input.enableGroundRun()
  return true
}
