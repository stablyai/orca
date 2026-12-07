import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'
import {
  canonicalCodexRolloutKey,
  isCodexThreadRootRollout
} from '../scanners/codex/codex-session-root-dedup'

type IndexedSession = { index: number; session: AiVaultSession }

function isCodexPaginatedRow(session: AiVaultSession): boolean {
  return (
    session.agent === 'codex' &&
    session.sessionId.length > 0 &&
    canonicalCodexRolloutKey(session.filePath) !== null
  )
}

function rowIsNewer(candidate: IndexedSession, best: IndexedSession): boolean {
  const candidateTime = sessionSortTime(candidate.session)
  const bestTime = sessionSortTime(best.session)
  if (candidateTime !== bestTime) {
    return candidateTime > bestTime
  }
  if (candidate.session.messageCount !== best.session.messageCount) {
    return candidate.session.messageCount > best.session.messageCount
  }
  return candidate.session.filePath < best.session.filePath
}

function hasConversationPreview(session: AiVaultSession): boolean {
  return session.previewMessages.some(
    (message) => message.role === 'user' || message.role === 'assistant'
  )
}

/** Codex paginates one thread across rollouts that all carry its ID; list them as the one conversation. */
export function mergeCodexPaginatedSessionRows(result: AiVaultListResult): AiVaultListResult {
  const groups = new Map<string, IndexedSession[]>()
  result.sessions.forEach((session, index) => {
    if (!isCodexPaginatedRow(session)) {
      return
    }
    const key = `${session.executionHostId}\0${session.sessionId}`
    const group = groups.get(key)
    if (group) {
      group.push({ index, session })
    } else {
      groups.set(key, [{ index, session }])
    }
  })

  const replacements = new Map<number, AiVaultSession>()
  const folded = new Set<number>()
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue
    }
    const anchor =
      group.find(({ session }) => isCodexThreadRootRollout(session.filePath)) ??
      group.reduce((best, row) => (rowIsNewer(best, row) ? row : best))
    const latest = group.reduce((best, row) => (rowIsNewer(row, best) ? row : best))
    // A revert writes a newest rollout that only carries session_meta, so keep the last real preview.
    const preview = group
      .filter(({ session }) => hasConversationPreview(session))
      .reduce<IndexedSession | null>(
        (best, row) => (best && !rowIsNewer(row, best) ? best : row),
        null
      )
    let messageCount = 0
    let totalTokens = 0
    let queuedMessageCount = 0
    let subagentTranscriptCount = 0
    for (const { index, session } of group) {
      messageCount += session.messageCount
      // Codex pages carry cumulative usage, so the newest page already counts earlier pages.
      totalTokens = Math.max(totalTokens, session.totalTokens)
      queuedMessageCount += session.queuedMessageCount
      subagentTranscriptCount += session.subagentTranscriptCount
      if (index !== latest.index) {
        folded.add(index)
      }
    }
    const merged: AiVaultSession = {
      ...anchor.session,
      createdAt: anchor.session.createdAt ?? latest.session.createdAt,
      updatedAt: latest.session.updatedAt ?? latest.session.modifiedAt,
      modifiedAt: latest.session.modifiedAt,
      model: latest.session.model ?? anchor.session.model,
      messageCount,
      totalTokens,
      queuedMessageCount,
      subagentTranscriptCount,
      previewMessages: (preview ?? latest).session.previewMessages,
      previewMessagesTruncated: true,
      lastUserPrompt: latest.session.lastUserPrompt ?? anchor.session.lastUserPrompt
    }
    replacements.set(latest.index, merged)
  }

  if (folded.size === 0) {
    return result
  }
  return {
    ...result,
    sessions: result.sessions.flatMap((session, index) =>
      folded.has(index) ? [] : [replacements.get(index) ?? session]
    ),
    hiddenRowCount: (result.hiddenRowCount ?? 0) + folded.size
  }
}
