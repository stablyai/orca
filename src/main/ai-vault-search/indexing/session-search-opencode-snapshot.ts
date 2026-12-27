import { createHash } from 'node:crypto'
import { splitOpenCodeSqliteCandidate } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { fileVersionStamp, type SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type {
  TranscriptMessage,
  TranscriptReadOutcome
} from '../../ai-vault/transcripts/session-transcript-consumers'
import type { SessionSearchIndexedFile } from '../storage/session-search-file-cursor'

export function isOpenCodeSnapshot(candidate: SessionFileCandidate): boolean {
  return (
    (candidate.agent === 'opencode' || candidate.agent === 'opencode2') &&
    fileVersionStamp(candidate.file) === undefined &&
    splitOpenCodeSqliteCandidate(candidate.file.path, candidate.agent) !== null
  )
}

// SQLite snapshots have no byte length. Prove the decoded message prefix, not the DB file or its mtime.
export function proveOpenCodeSnapshot(
  candidate: SessionFileCandidate,
  messages: readonly TranscriptMessage[],
  cursor: SessionSearchIndexedFile | null
) {
  const digest = createHash('sha256').update(
    JSON.stringify(['opencode-v1', candidate.agent, candidate.file.path])
  )
  const count = messages.length
  const previous = cursor?.snapshotHash
  let offset: number | null = null
  for (let i = 0; i <= count; i++) {
    if (
      previous &&
      i === cursor?.byteOffset &&
      previous.startsWith(`${digest.copy().digest('hex')}:`)
    ) {
      offset = i
    }
    if (i === count) {
      break
    }
    const row = messages[i]!
    digest.update(
      JSON.stringify([row.role, row.timestamp, row.textTruncated === true, row.text.length])
    )
    digest.update(row.text, 'utf16le')
  }
  const hash = digest.digest('hex')
  return {
    offset,
    outcome(outcome: TranscriptReadOutcome): TranscriptReadOutcome | null {
      const session = outcome.session
      if (!session) {
        return outcome
      }
      const metadata = createHash('sha256')
        .update(
          JSON.stringify([
            candidate.file.mtimeMs,
            session.agent,
            session.sessionId,
            session.filePath,
            session.codexHome,
            session.title,
            session.cwd,
            session.branch,
            session.createdAt,
            session.updatedAt,
            session.messageCount,
            session.resumeCommand
          ])
        )
        .digest('hex')
      const prefixHash = `${hash}:${metadata}`
      // A cold history list may reread a current entry. Leave its generation and FTS rows alone.
      if (offset === count && prefixHash === previous) {
        return null
      }
      return { ...outcome, byteOffset: count, prefixHash }
    }
  }
}
