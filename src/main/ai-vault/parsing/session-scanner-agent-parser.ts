import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import { parseQoderSessionFile } from '../scanners/qoder/session-scanner-qoder-parser'
import { parseCodebuddySessionFile } from '../scanners/codebuddy/session-scanner-codebuddy-parser'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { parseDevinSessionFile } from '../scanners/devin/session-scanner-devin-parser'
import { parseAntigravitySessionFile } from '../scanners/antigravity/session-scanner-antigravity-parser'
import { parseDroidSessionFile } from '../scanners/droid/session-scanner-droid-parser'
import { parseClineSessionFile } from '../scanners/cline/session-scanner-cline-parser'
import { parseGrokSessionFile } from '../scanners/grok/session-scanner-grok-parser'
import { parseGrokAgentHostSessionFile } from '../scanners/grok/session-scanner-grok-agent-host-parser'
import { grokAgentHostMetadataPath } from '../scanners/grok/session-scanner-grok-agent-host-paths'
import {
  parseMessageGraphSessionFile,
  parseRovoSessionFile
} from '../scanners/session-scanner-graph-parsers'
import { parseKimiSessionFile } from '../scanners/kimi/session-scanner-kimi-parser'
import { parseMuseSessionFile } from '../scanners/muse/session-scanner-muse-parser'
import { splitOpenCodeSqliteCandidate } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { parseJcodeSessionFile } from '../scanners/jcode/session-scanner-jcode-parser'
import { parseKiroSessionFile } from '../scanners/kiro/session-scanner-kiro-parser'
import { parseVibeSessionFile } from '../scanners/mistral-vibe/session-scanner-vibe-parser'
import { parseVibeUnifiedSessionFile } from '../scanners/mistral-vibe/session-scanner-vibe-unified-parser'
import { isVibeUnifiedSessionPath } from '../../../shared/ai-vault/session-display/vibe-unified-session-path'
import { parseDshSessionFile } from '../scanners/dsh/session-scanner-dsh-parser'
import {
  isKiroV3SessionManifestPath,
  parseKiroV3SessionFile
} from '../scanners/kiro/session-scanner-kiro-v3-parser'
import {
  captureForHost,
  parseForHost
} from '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { parseClaudeSessionFile } from '../scanners/claude/session-scanner-primary-parsers'
import { parseGeminiSessionFile } from '../scanners/gemini/session-scanner-gemini-parsers'
import { parseCodexSessionFile } from '../scanners/codex/session-scanner-codex-parser'
import { parseCopilotSessionFile } from '../scanners/copilot/session-scanner-copilot-parser'
import { parseCursorSessionFile } from '../scanners/cursor/session-scanner-cursor-parser'
import { parseCursorAcpSessionFile } from '../scanners/cursor/session-scanner-cursor-acp-sessions'
import { isCursorAcpSessionStorePath } from '../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { splitOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { parseOrcaJournalSession } from '../scanners/orca-journal/session-scanner-orca-journal-parser'
import { parseOpenCodeSessionFile } from '../scanners/opencode/session-scanner-opencode-parser'
import type { SqliteReaderAgent } from '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import type { SessionFileCandidate } from '../session-scanner-types'
import type { TranscriptMessageSink } from '../transcripts/session-transcript-consumers'
import type { SkippedTranscriptRecord } from '../transcripts/session-transcript-record-budget'

/** Listing needs only a preview; active message sinks require the full transcript. */
async function readOpenCodeSqliteCandidate(
  sqliteCandidate: { dbPath: string; sessionId: string },
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  agent?: SqliteReaderAgent
): Promise<AiVaultSession | null> {
  throwIfAiVaultScanCancelled(signal)
  const request = { ...sqliteCandidate, platform, signal, agent }
  if (!messages?.active) {
    const session = await waitForAiVaultScan(parseForHost(request), signal)
    throwIfAiVaultScanCancelled(signal)
    return session
  }
  const result = await waitForAiVaultScan(captureForHost(request), signal)
  if (result.incomplete) {
    messages.markIncomplete?.()
    return result.session
  }
  for (const message of result.messages) {
    throwIfAiVaultScanCancelled(signal)
    messages.push(message)
    await waitForAiVaultScan(messages.drain?.() ?? Promise.resolve(), signal)
  }
  throwIfAiVaultScanCancelled(signal)
  return result.session
}

export async function parseAgentSessionFile(
  candidate: SessionFileCandidate,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
): Promise<AiVaultSession | null> {
  const orcaJournal = splitOrcaJournalSessionPath(candidate.file.path)
  if (orcaJournal) {
    return parseOrcaJournalSession({
      ...orcaJournal,
      platform,
      signal,
      folderWorkspacePathsById: candidate.folderWorkspacePathsById,
      taskFolderRootsByWorkspaceId: candidate.taskFolderRootsByWorkspaceId
    })
  }
  switch (candidate.agent) {
    case 'qoder':
      return parseQoderSessionFile(candidate.file, platform, messages)
    case 'codebuddy':
      return parseCodebuddySessionFile(candidate.file, platform, messages)
    case 'claude':
      return parseClaudeSessionFile(candidate.file, platform, messages)
    case 'codex':
      return parseCodexSessionFile(
        candidate.file,
        platform,
        candidate.codexHome,
        undefined,
        messages
      )
    case 'gemini':
      return parseGeminiSessionFile(candidate.file, platform, messages, signal)
    case 'antigravity':
      return parseAntigravitySessionFile(
        candidate.file,
        platform,
        messages,
        signal,
        onSkippedRecords
      )
    case 'copilot':
      return parseCopilotSessionFile(candidate.file, platform, messages)
    case 'cursor':
      return isCursorAcpSessionStorePath(candidate.file.path)
        ? parseCursorAcpSessionFile(candidate.file, platform, signal)
        : parseCursorSessionFile(candidate.file, platform, messages)
    case 'opencode': {
      // Synthetic db#id paths identify SQLite sessions; real paths retain the legacy JSON parser.
      const sqliteCandidate = splitOpenCodeSqliteCandidate(candidate.file.path)
      if (sqliteCandidate) {
        return readOpenCodeSqliteCandidate(sqliteCandidate, platform, messages, signal)
      }
      return parseOpenCodeSessionFile(candidate.file, platform, messages, signal)
    }
    case 'opencode2': {
      const sqliteCandidate = splitOpenCodeSqliteCandidate(candidate.file.path)
      if (sqliteCandidate) {
        return readOpenCodeSqliteCandidate(sqliteCandidate, platform, messages, signal, 'opencode2')
      }
      return null
    }
    case 'zcode': {
      const sqliteCandidate = splitOpenCodeSqliteCandidate(candidate.file.path, 'zcode')
      return sqliteCandidate
        ? readOpenCodeSqliteCandidate(sqliteCandidate, platform, messages, signal, 'zcode')
        : null
    }
    case 'grok':
      return grokAgentHostMetadataPath(candidate.file.path)
        ? parseGrokAgentHostSessionFile(candidate.file, platform, messages, signal)
        : parseGrokSessionFile(candidate.file, platform, messages, signal)
    case 'hermes': {
      const sqliteCandidate = splitOpenCodeSqliteCandidate(candidate.file.path, 'hermes')
      return sqliteCandidate
        ? readOpenCodeSqliteCandidate(sqliteCandidate, platform, messages, signal, 'hermes')
        : null
    }
    case 'rovo':
      return parseRovoSessionFile(candidate.file, platform, messages, signal)
    case 'openclaw':
      return parseMessageGraphSessionFile('openclaw', candidate.file, platform, messages)
    case 'pi':
      return parseMessageGraphSessionFile('pi', candidate.file, platform, messages)
    case 'omp':
      return parseMessageGraphSessionFile('omp', candidate.file, platform, messages)
    case 'prime-agent':
      return parseMessageGraphSessionFile('prime-agent', candidate.file, platform, messages)
    case 'droid':
      return parseDroidSessionFile(candidate.file, platform, messages)
    case 'cline':
      return parseClineSessionFile(candidate.file, platform, messages, signal)
    case 'devin': {
      const sqliteCandidate = splitOpenCodeSqliteCandidate(candidate.file.path, 'devin')
      return sqliteCandidate
        ? readOpenCodeSqliteCandidate(sqliteCandidate, platform, messages, signal, 'devin')
        : parseDevinSessionFile(candidate.file, platform, messages, signal)
    }
    case 'kimi':
      return parseKimiSessionFile(candidate.file, platform, messages, signal)
    case 'muse':
      return parseMuseSessionFile(candidate.file, platform, messages, signal, onSkippedRecords)
    case 'jcode':
      return parseJcodeSessionFile(candidate.file, platform, messages, signal)
    case 'kiro':
      return isKiroV3SessionManifestPath(candidate.file.path)
        ? parseKiroV3SessionFile(candidate.file, platform, messages, onSkippedRecords, signal)
        : parseKiroSessionFile(candidate.file, platform, messages, onSkippedRecords, signal)
    case 'mistral-vibe':
      return isVibeUnifiedSessionPath(candidate.file.path)
        ? parseVibeUnifiedSessionFile(candidate.file, platform, messages, signal)
        : parseVibeSessionFile(candidate.file, platform, messages, signal)
    case 'dsh':
      return parseDshSessionFile(candidate.file, platform, messages, signal, onSkippedRecords)
  }
}
