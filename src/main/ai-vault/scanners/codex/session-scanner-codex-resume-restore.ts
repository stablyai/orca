import type { FileWithMtime, ResumableSessionParseState } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  cloneCodexParseState,
  codexResumeStateFromParseState,
  createCodexParseState,
  type CodexSessionParseState
} from './session-scanner-codex-parser'
import {
  codexParseStateSnapshot,
  readCodexParseStateSnapshot
} from './session-scanner-codex-resume-snapshot'
import { readCodexSessionIndexTitle } from './session-scanner-codex-title-index'

/** The Codex resume state, plus a plain-data snapshot so a restarted scanner can resume it. */
export function createSnapshottableCodexResumeState(
  file: FileWithMtime,
  codexHome: string | null,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return snapshottable(file, codexHome, createCodexParseState(file, messages))
}

/** A resume state rebuilt from a persisted snapshot, or null when the snapshot is unusable. */
export function restoreCodexSessionResumeState(
  file: FileWithMtime,
  codexHome: string | null,
  messages: TranscriptMessageSink,
  snapshot: unknown
): ResumableSessionParseState | null {
  const state = readCodexParseStateSnapshot(snapshot, file.path, messages)
  return state ? snapshottable(file, codexHome, state) : null
}

function snapshottable(
  file: FileWithMtime,
  codexHome: string | null,
  state: CodexSessionParseState
): ResumableSessionParseState {
  return {
    ...codexResumeStateFromParseState(state, codexHome, (sessionId) =>
      readCodexSessionIndexTitle(file.path, codexHome, sessionId)
    ),
    // Clones must stay snapshottable: the reader persists the clone it cached.
    clone: () => snapshottable(file, codexHome, cloneCodexParseState(state)),
    snapshot: () => codexParseStateSnapshot(state)
  }
}
