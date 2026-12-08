import type { FileWithMtime, ResumableSessionParseState } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { codexResumeStateFromParseState } from './session-scanner-codex-parser'
import { readCodexParseStateSnapshot } from './session-scanner-codex-resume-snapshot'
import { readCodexSessionIndexTitle } from './session-scanner-codex-title-index'

/** A resume state rebuilt from a persisted snapshot, or null when the snapshot is unusable. */
export function restoreCodexSessionResumeState(
  file: FileWithMtime,
  codexHome: string | null,
  messages: TranscriptMessageSink,
  snapshot: unknown
): ResumableSessionParseState | null {
  const state = readCodexParseStateSnapshot(snapshot, file.path, messages)
  return state
    ? codexResumeStateFromParseState(state, codexHome, (sessionId) =>
        readCodexSessionIndexTitle(file.path, codexHome, sessionId)
      )
    : null
}
