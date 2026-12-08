import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { sessionFileExecutionNamespace } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'
import {
  canonicalCodexRolloutKey,
  isCodexThreadRootRollout
} from '../scanners/codex/codex-session-root-dedup'

function isNewer(candidate: AiVaultSession, best: AiVaultSession): boolean {
  const candidateTime = sessionSortTime(candidate)
  const bestTime = sessionSortTime(best)
  if (candidateTime !== bestTime) {
    return candidateTime > bestTime
  }
  if (candidate.messageCount !== best.messageCount) {
    return candidate.messageCount > best.messageCount
  }
  return candidate.filePath < best.filePath
}

function newest(pages: readonly AiVaultSession[]): AiVaultSession | undefined {
  return pages.reduce<AiVaultSession | undefined>(
    (best, page) => (best && !isNewer(page, best) ? best : page),
    undefined
  )
}

function hasConversationPreview(session: AiVaultSession): boolean {
  return session.previewMessages.some(
    (message) => message.role === 'user' || message.role === 'assistant'
  )
}

function mergeThreadPages(pages: readonly AiVaultSession[]): AiVaultSession {
  const latest = newest(pages)!
  // Anchor on the first page: it holds the thread header, so title, first prompt and row id stay stable.
  const anchor =
    pages.find((page) => isCodexThreadRootRollout(page.filePath)) ??
    pages.reduce((oldest, page) => (isNewer(oldest, page) ? page : oldest))
  // A revert starts a page holding only session_meta, so show the last page with a real conversation.
  const preview = newest(pages.filter(hasConversationPreview)) ?? latest
  return {
    ...anchor,
    createdAt: anchor.createdAt ?? latest.createdAt,
    updatedAt: latest.updatedAt ?? latest.modifiedAt,
    modifiedAt: latest.modifiedAt,
    model: latest.model ?? anchor.model,
    // Each page holds only its own messages, but token_count totals are cumulative per thread.
    messageCount: pages.reduce((sum, page) => sum + page.messageCount, 0),
    totalTokens: Math.max(...pages.map((page) => page.totalTokens)),
    previewMessages: preview.previewMessages,
    previewMessagesTruncated:
      preview.previewMessagesTruncated === true ||
      preview !== anchor ||
      !isCodexThreadRootRollout(anchor.filePath),
    lastUserPrompt:
      newest(pages.filter((page) => page.lastUserPrompt != null))?.lastUserPrompt ??
      anchor.lastUserPrompt
  }
}

/** Codex splits one thread across `rollout-<stamp>-<threadId>[_<rolloutId>]` files; list it once, at its newest page's position. */
export function mergeCodexPaginatedSessionRows(sessions: AiVaultSession[]): AiVaultSession[] {
  const pagesByThread = new Map<string, AiVaultSession[]>()
  for (const session of sessions) {
    if (
      session.agent !== 'codex' ||
      !session.sessionId ||
      canonicalCodexRolloutKey(session.filePath) === null
    ) {
      continue
    }
    // Native and WSL homes share executionHostId 'local', so the namespace keeps them apart.
    const key = `${session.executionHostId}\0${sessionFileExecutionNamespace(session.filePath)}\0${session.sessionId}`
    const pages = pagesByThread.get(key)
    if (pages) {
      pages.push(session)
    } else {
      pagesByThread.set(key, [session])
    }
  }
  const mergedByLatest = new Map<AiVaultSession, AiVaultSession>()
  const folded = new Set<AiVaultSession>()
  for (const pages of pagesByThread.values()) {
    if (pages.length < 2) {
      continue
    }
    const latest = newest(pages)!
    mergedByLatest.set(latest, mergeThreadPages(pages))
    for (const page of pages) {
      if (page !== latest) {
        folded.add(page)
      }
    }
  }
  if (folded.size === 0) {
    return sessions
  }
  return sessions.flatMap((session) =>
    folded.has(session) ? [] : [mergedByLatest.get(session) ?? session]
  )
}
