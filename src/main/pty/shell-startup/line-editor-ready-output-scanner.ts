const LINE_EDITOR_READY_SEQUENCES = ['\x1b[?2004h', '\x1b[?1034h', '\x1b]133;A\x07'] as const
/** Kiro's shell integration prints this only inside PS1, so a `vared` in a startup file cannot fake it. */
export const KIRO_PROMPT_START_SEQUENCES = ['\x1b]697;StartPrompt\x07'] as const

export type LineEditorReadyOutputScanState = {
  tail: string
  readonly sequences: readonly string[]
  readonly maxTailLength: number
}

export function createLineEditorReadyOutputScanState(
  sequences: readonly string[] = LINE_EDITOR_READY_SEQUENCES
): LineEditorReadyOutputScanState {
  // One short of the longest sequence, so a complete one is never carried over and counted again.
  const maxTailLength = Math.max(...sequences.map((value) => value.length)) - 1
  return { tail: '', sequences, maxTailLength }
}

export function scanForLineEditorReadyOutput(
  state: LineEditorReadyOutputScanState,
  data: string
): boolean {
  const combined = state.tail + data
  state.tail = combined.slice(-state.maxTailLength)
  return state.sequences.some((sequence) => combined.includes(sequence))
}
