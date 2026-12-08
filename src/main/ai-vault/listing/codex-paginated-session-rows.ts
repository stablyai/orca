import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '../../../shared/ai-vault/resume/ai-vault-resume-command'
import { sessionFileExecutionNamespace } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'
import {
  canonicalCodexRolloutKey,
  isCodexThreadRootRollout
} from '../scanners/codex/codex-session-root-dedup'

function sortTime(session: AiVaultSession): number {
  const time = sessionSortTime(session)
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
}

function isNewer(candidate: AiVaultSession, best: AiVaultSession): boolean {
  const candidateTime = sortTime(candidate)
  const bestTime = sortTime(best)
  if (candidateTime !== bestTime) {
    return candidateTime > bestTime
  }
  if (candidate.messageCount !== best.messageCount) {
    return candidate.messageCount > best.messageCount
  }
  return candidate.filePath < best.filePath
}

function newest(
  pages: readonly AiVaultSession[],
  match: (page: AiVaultSession) => boolean = () => true
): AiVaultSession | undefined {
  let best: AiVaultSession | undefined
  for (const page of pages) {
    if (match(page) && (!best || isNewer(page, best))) {
      best = page
    }
  }
  return best
}

function oldest(
  pages: readonly AiVaultSession[],
  match: (page: AiVaultSession) => boolean = () => true
): AiVaultSession | undefined {
  let best: AiVaultSession | undefined
  for (const page of pages) {
    if (match(page) && (!best || isNewer(best, page))) {
      best = page
    }
  }
  return best
}

function earliestCreatedAt(pages: readonly AiVaultSession[]): string | null {
  let earliest: string | null = null
  let earliestMs = Number.POSITIVE_INFINITY
  for (const page of pages) {
    if (!page.createdAt) {
      continue
    }
    const ms = Date.parse(page.createdAt)
    if (Number.isFinite(ms) && ms < earliestMs) {
      earliest = page.createdAt
      earliestMs = ms
    }
  }
  return earliest
}

function hasConversationPreview(session: AiVaultSession): boolean {
  return session.previewMessages.some(
    (message) => message.role === 'user' || message.role === 'assistant'
  )
}

function mergeThreadPages(pages: readonly AiVaultSession[]): AiVaultSession {
  const latest = newest(pages)!
  // Anchor on the first page: it holds the thread header, so title, first prompt and row id stay stable.
  const anchor = oldest(pages, (page) => isCodexThreadRootRollout(page.filePath)) ?? oldest(pages)!
  // A revert starts a page holding only session_meta, so show the last page with a real conversation.
  const preview = newest(pages, hasConversationPreview) ?? latest
  // A resumed thread can move; like a single rollout's last turn_context, the newest page says where it runs.
  const located = newest(pages, (page) => page.cwd !== null) ?? anchor
  const titled =
    anchor.titleKind === 'named'
      ? anchor
      : (newest(pages, (page) => page.titleKind === 'named') ?? anchor)
  const branch =
    located.branch ??
    newest(pages, (page) => page.cwd === located.cwd && page.branch !== null)?.branch ??
    null
  const resumeCommand =
    located.cwd === anchor.cwd
      ? anchor.resumeCommand
      : located.codexHome === anchor.codexHome
        ? located.resumeCommand
        : buildAiVaultResumeCommand({
            agent: 'codex',
            sessionId: anchor.sessionId,
            cwd: located.cwd,
            platform: anchor.executionHostPlatform ?? process.platform,
            codexHome: anchor.codexHome
          })
  const previewMessagesTruncated =
    preview.previewMessagesTruncated === true ||
    preview !== anchor ||
    !isCodexThreadRootRollout(anchor.filePath)
  const lastUserPrompt =
    newest(pages, (page) => page.lastUserPrompt != null)?.lastUserPrompt ?? anchor.lastUserPrompt
  const {
    cwdAliases: _anchorAliases,
    previewMessagesTruncated: _anchorTruncated,
    lastUserPrompt: _anchorLastUserPrompt,
    ...anchorRow
  } = anchor
  return {
    ...anchorRow,
    title: titled.title,
    ...(titled.titleKind ? { titleKind: titled.titleKind } : {}),
    cwd: located.cwd,
    ...(located.cwdAliases ? { cwdAliases: located.cwdAliases } : {}),
    branch,
    createdAt: anchor.createdAt ?? earliestCreatedAt(pages),
    updatedAt: latest.updatedAt ?? latest.modifiedAt,
    modifiedAt: latest.modifiedAt,
    model: newest(pages, (page) => page.model !== null)?.model ?? null,
    // Each page holds only its own messages, but token_count totals are cumulative per thread.
    messageCount: pages.reduce((sum, page) => sum + page.messageCount, 0),
    totalTokens: pages.reduce((max, page) => Math.max(max, page.totalTokens), 0),
    previewMessages: preview.previewMessages,
    ...(previewMessagesTruncated ? { previewMessagesTruncated: true } : {}),
    ...(lastUserPrompt !== undefined ? { lastUserPrompt } : {}),
    resumeCommand
  }
}

/** Codex splits one thread across `rollout-<stamp>-<threadId>[_<rolloutId>]` files; list it once, at its newest page's position. */
export function mergeCodexPaginatedSessionRows(sessions: AiVaultSession[]): AiVaultSession[] {
  const pagesByThread = new Map<string, AiVaultSession[]>()
  for (const session of sessions) {
    if (
      session.agent !== 'codex' ||
      session.subagent !== null ||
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
