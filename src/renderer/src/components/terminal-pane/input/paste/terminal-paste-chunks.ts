import './terminal-bracketed-paste'
import { iterateTerminalPasteChunks } from '../../../../../../shared/terminal/input/terminal-paste-content-chunks'
import { TERMINAL_PASTE_CHUNK_MAX_BYTES } from './terminal-paste-limits'
import type { TerminalPastePlan } from './terminal-paste-model'

export function chunkTerminalPastePlan(plan: TerminalPastePlan): string[] {
  return [...iterateTerminalPastePlanChunks(plan)]
}

export function iterateTerminalPastePlanChunks(plan: TerminalPastePlan): Generator<string> {
  return iterateTerminalPasteChunks(plan, TERMINAL_PASTE_CHUNK_MAX_BYTES)
}
