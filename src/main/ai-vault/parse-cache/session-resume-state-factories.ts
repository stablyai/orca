import { createQoderSessionResumeState } from '../scanners/qoder/session-scanner-qoder-parser'
import { createAntigravitySessionResumeState } from '../scanners/antigravity/session-scanner-antigravity-parser'
import { createDshSessionResumeState } from '../scanners/dsh/session-scanner-dsh-parser'
import { createCodexSessionResumeState } from '../scanners/codex/session-scanner-codex-parser'
import { restoreCodexSessionResumeState } from '../scanners/codex/session-scanner-codex-resume-restore'
import { createDroidSessionResumeState } from '../scanners/droid/session-scanner-droid-parser'
import { createMessageGraphSessionResumeState } from '../scanners/session-scanner-graph-parsers'
import { createClaudeSessionResumeState } from '../scanners/claude/session-scanner-primary-parsers'
import { createCodebuddySessionResumeState } from '../scanners/codebuddy/session-scanner-codebuddy-parser'
import { createGeminiJsonlSessionResumeState } from '../scanners/gemini/session-scanner-gemini-parsers'
import { createCopilotSessionResumeState } from '../scanners/copilot/session-scanner-copilot-parser'
import { createCursorSessionResumeState } from '../scanners/cursor/session-scanner-cursor-parser'
import { isCursorAcpSessionStorePath } from '../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { isOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import type { ResumableSessionParseState, SessionFileCandidate } from '../session-scanner-types'
import type { TranscriptMessageSink } from '../transcripts/session-transcript-consumers'

// Resume only append-only folds; return factories so cached resumes avoid allocating throwaway state.
export function resumableStateFactoryFor(
  candidate: SessionFileCandidate
): ((messages: TranscriptMessageSink) => ResumableSessionParseState) | null {
  if (isOrcaJournalSessionPath(candidate.file.path)) {
    return null
  }
  switch (candidate.agent) {
    case 'claude':
      return (messages) => createClaudeSessionResumeState(candidate.file, messages)
    case 'qoder':
      return (messages) => createQoderSessionResumeState(candidate.file, messages)
    case 'codebuddy':
      return (messages) => createCodebuddySessionResumeState(candidate.file, messages)
    case 'codex':
      return (messages) =>
        createCodexSessionResumeState(candidate.file, candidate.codexHome, messages)
    case 'cursor':
      return isCursorAcpSessionStorePath(candidate.file.path)
        ? null
        : (messages) => createCursorSessionResumeState(candidate.file, messages)
    case 'copilot':
      return (messages) => createCopilotSessionResumeState(candidate.file, messages)
    case 'droid':
      return (messages) => createDroidSessionResumeState(candidate.file, messages)
    case 'openclaw':
    case 'pi':
    case 'omp':
    case 'prime-agent': {
      const agent = candidate.agent
      return (messages) => createMessageGraphSessionResumeState(agent, candidate.file, messages)
    }
    case 'gemini':
      return candidate.file.path.endsWith('.jsonl')
        ? (messages) => createGeminiJsonlSessionResumeState(candidate.file, messages)
        : null
    case 'antigravity':
      return (messages) => createAntigravitySessionResumeState(candidate.file, messages)
    case 'dsh':
      return (messages) => createDshSessionResumeState(candidate.file, messages)
    case 'devin':
    case 'grok':
    case 'hermes':
    case 'jcode':
    case 'cline':
    case 'kimi':
    case 'kiro':
    case 'muse':
    case 'opencode':
    case 'opencode2':
    case 'zcode':
    case 'rovo':
      return null
  }
}

/** Folds that persist plain-data state; any other agent re-reads after a scanner restart. */
export function restoredResumableStateFor(
  candidate: SessionFileCandidate,
  messages: TranscriptMessageSink,
  snapshot: unknown
): ResumableSessionParseState | null {
  if (candidate.agent !== 'codex' || isOrcaJournalSessionPath(candidate.file.path)) {
    return null
  }
  return restoreCodexSessionResumeState(candidate.file, candidate.codexHome, messages, snapshot)
}
