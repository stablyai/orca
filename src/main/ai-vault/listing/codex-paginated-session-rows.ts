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

function hasConversationPreview(session: AiVaultSession): boolean {
  return session.previewMessages.some(
    (message) => message.role === 'user' || message.role === 'assistant'
  )
}

function mergeThreadPages(pages: readonly AiVaultSession[]): {
  latest: AiVaultSession
  merged: AiVaultSession
} {
  let latest = pages[0]
  let oldestPage = pages[0]
  let oldestRoot: AiVaultSession | undefined
  let preview: AiVaultSession | undefined
  let located: AiVaultSession | undefined
  let named: AiVaultSession | undefined
  let modeled: AiVaultSession | undefined
  let prompted: AiVaultSession | undefined
  let earliestCreated: string | null = null
  let earliestCreatedMs = Number.POSITIVE_INFINITY
  let messageCount = 0
  let totalTokens = 0

  for (const page of pages) {
    if (page !== latest && isNewer(page, latest)) {
      latest = page
    }
    if (page !== oldestPage && isNewer(oldestPage, page)) {
      oldestPage = page
    }
    if (isCodexThreadRootRollout(page.filePath) && (!oldestRoot || isNewer(oldestRoot, page))) {
      oldestRoot = page
    }
    if (hasConversationPreview(page) && (!preview || isNewer(page, preview))) {
      preview = page
    }
    if (page.cwd !== null && (!located || isNewer(page, located))) {
      located = page
    }
    if (page.titleKind === 'named' && (!named || isNewer(page, named))) {
      named = page
    }
    if (page.model !== null && (!modeled || isNewer(page, modeled))) {
      modeled = page
    }
    if (page.lastUserPrompt != null && (!prompted || isNewer(page, prompted))) {
      prompted = page
    }
    if (page.createdAt) {
      const createdMs = Date.parse(page.createdAt)
      if (Number.isFinite(createdMs) && createdMs < earliestCreatedMs) {
        earliestCreated = page.createdAt
        earliestCreatedMs = createdMs
      }
    }
    messageCount += page.messageCount
    totalTokens = Math.max(totalTokens, page.totalTokens)
  }

  // Anchor on the first page: it holds the thread header, so title, first prompt and row id stay stable.
  const anchor = oldestRoot ?? oldestPage
  // A revert starts a page holding only session_meta, so show the last page with a real conversation.
  const shownPreview = preview ?? latest
  // A resumed thread can move; like a single rollout's last turn_context, the newest page says where it runs.
  const location = located ?? anchor
  const titled = anchor.titleKind === 'named' ? anchor : (named ?? anchor)
  let branch = location.branch
  if (branch === null) {
    let branchPage: AiVaultSession | undefined
    for (const page of pages) {
      if (
        page.cwd === location.cwd &&
        page.branch !== null &&
        (!branchPage || isNewer(page, branchPage))
      ) {
        branchPage = page
      }
    }
    branch = branchPage?.branch ?? null
  }
  const resumeCommand =
    location.cwd === anchor.cwd
      ? anchor.resumeCommand
      : location.codexHome === anchor.codexHome
        ? location.resumeCommand
        : buildAiVaultResumeCommand({
            agent: 'codex',
            sessionId: anchor.sessionId,
            cwd: location.cwd,
            platform: anchor.executionHostPlatform ?? process.platform,
            codexHome: anchor.codexHome
          })
  const previewMessagesTruncated =
    shownPreview.previewMessagesTruncated === true || shownPreview !== anchor || !oldestRoot
  const lastUserPrompt = prompted?.lastUserPrompt ?? anchor.lastUserPrompt
  const {
    cwdAliases: _anchorAliases,
    previewMessagesTruncated: _anchorTruncated,
    lastUserPrompt: _anchorLastUserPrompt,
    ...anchorRow
  } = anchor
  return {
    latest,
    merged: {
      ...anchorRow,
      title: titled.title,
      ...(titled.titleKind ? { titleKind: titled.titleKind } : {}),
      cwd: location.cwd,
      ...(location.cwdAliases ? { cwdAliases: location.cwdAliases } : {}),
      branch,
      createdAt: anchor.createdAt ?? earliestCreated,
      updatedAt: latest.updatedAt ?? latest.modifiedAt,
      modifiedAt: latest.modifiedAt,
      model: modeled?.model ?? null,
      // Each page holds only its own messages, but token_count totals are cumulative per thread.
      messageCount,
      totalTokens,
      previewMessages: shownPreview.previewMessages,
      ...(previewMessagesTruncated ? { previewMessagesTruncated: true } : {}),
      ...(lastUserPrompt !== undefined ? { lastUserPrompt } : {}),
      resumeCommand
    }
  }
}

/** Codex splits one thread across `rollout-<stamp>-<threadId>[_<rolloutId>]` files; list it once, at its newest page's position. */
export function mergeCodexPaginatedSessionRows(sessions: AiVaultSession[]): AiVaultSession[] {
  // Group by sessionId first so singleton threads skip rollout-name parsing and namespace checks.
  const firstBySessionId = new Map<string, AiVaultSession>()
  let contestedBySessionId: Map<string, AiVaultSession[]> | undefined
  for (const session of sessions) {
    if (session.agent !== 'codex' || session.subagent !== null || !session.sessionId) {
      continue
    }
    const existing = firstBySessionId.get(session.sessionId)
    if (!existing) {
      firstBySessionId.set(session.sessionId, session)
      continue
    }
    contestedBySessionId ??= new Map()
    const group = contestedBySessionId.get(session.sessionId)
    if (group) {
      group.push(session)
    } else {
      contestedBySessionId.set(session.sessionId, [existing, session])
    }
  }
  if (!contestedBySessionId) {
    return sessions
  }

  const mergedByLatest = new Map<AiVaultSession, AiVaultSession>()
  const folded = new Set<AiVaultSession>()
  for (const candidates of contestedBySessionId.values()) {
    const pagesByScope = new Map<string, AiVaultSession[]>()
    for (const session of candidates) {
      if (canonicalCodexRolloutKey(session.filePath) === null) {
        continue
      }
      // Native and WSL homes share executionHostId 'local', so the namespace keeps them apart.
      const scope = `${session.executionHostId}\0${sessionFileExecutionNamespace(session.filePath)}`
      const pages = pagesByScope.get(scope)
      if (pages) {
        pages.push(session)
      } else {
        pagesByScope.set(scope, [session])
      }
    }
    for (const pages of pagesByScope.values()) {
      if (pages.length < 2) {
        continue
      }
      const { latest, merged } = mergeThreadPages(pages)
      mergedByLatest.set(latest, merged)
      for (const page of pages) {
        if (page !== latest) {
          folded.add(page)
        }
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
