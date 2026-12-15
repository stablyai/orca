import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../shared/ai-vault/contracts/ai-vault-types'
import { cursorChatMetaRefusals } from './scanners/cursor/session-scanner-cursor-chat-meta'
import { recordSessionScanIssue } from './parsing/session-scan-issues'
import { dedupeScannedSessions } from './parsing/session-root-dedup'
import { sessionSortTime } from './parsing/session-scanner-accumulator'
export function recordCursorChatMetaRefusals(issues: AiVaultScanIssue[]): void {
  for (const refusal of cursorChatMetaRefusals()) {
    // Report each refused chats root once across its Cursor transcripts.
    recordSessionScanIssue(issues, { agent: 'cursor', path: refusal.chatsRoot, ...refusal.text })
  }
}

// Merge scope recovery without applying the global recency cap again.
export function mergeSessions(
  cappedSessions: AiVaultSession[],
  scopeSessions: AiVaultSession[]
): AiVaultSession[] {
  if (scopeSessions.length === 0) {
    return cappedSessions
  }
  const byId = new Map<string, AiVaultSession>()
  for (const session of cappedSessions) {
    byId.set(session.id, session)
  }
  for (const session of scopeSessions) {
    byId.set(session.id, session)
  }
  return dedupeScannedSessions([...byId.values()]).sort(
    (left, right) => sessionSortTime(right) - sessionSortTime(left)
  )
}
