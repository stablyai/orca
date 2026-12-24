const LINE_EDITOR_READY_SEQUENCES = ['\x1b[?2004h', '\x1b[?1034h', '\x1b]133;A\x07'] as const
/** Kiro's shell integration prints this only inside PS1, so a `vared` in a startup file cannot fake it. */
export const KIRO_PROMPT_START_SEQUENCES = ['\x1b]697;StartPrompt\x07'] as const
const MAX_SEQUENCE_LENGTH = Math.max(
  ...[...LINE_EDITOR_READY_SEQUENCES, ...KIRO_PROMPT_START_SEQUENCES].map((value) => value.length)
)

export type LineEditorReadyOutputScanState = {
  tail: string
}

export function createLineEditorReadyOutputScanState(): LineEditorReadyOutputScanState {
  return { tail: '' }
}

export function scanForLineEditorReadyOutput(
  state: LineEditorReadyOutputScanState,
  data: string,
  sequences: readonly string[] = LINE_EDITOR_READY_SEQUENCES
): boolean {
  const combined = state.tail + data
  state.tail = combined.slice(-(MAX_SEQUENCE_LENGTH - 1))
  return sequences.some((sequence) => combined.includes(sequence))
}
