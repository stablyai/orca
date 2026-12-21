import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '../../../shared/ai-vault/resume/ai-vault-resume-command'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { parseCanonicalCodexRollout } from '../scanners/codex/codex-session-root-dedup'

type ContestedPage = {
  session: AiVaultSession
  filePath: string
  updatedAt: string | null
  time: number
  isRoot: boolean
}

// Memoize per immutable scan array so cache-hit projections skip re-folding unchanged lists.
const foldedRowsCache = new WeakMap<readonly AiVaultSession[], AiVaultSession[]>()
const latestConversationPages = new WeakMap<AiVaultSession, AiVaultSession>()

/** The row ID stays at the root even when a revert selects another physical page. */
export function codexConversationPage(row: AiVaultSession): AiVaultSession {
  return latestConversationPages.get(row) ?? row
}

export function resolveCodexConversationPage(sessions: AiVaultSession[], anchor: AiVaultSession) {
  const scope = parseCanonicalCodexRollout(anchor.filePath)
  if (!scope || anchor.subagent !== null) {
    return anchor
  }
  const pages = sessions.filter(
    (row) =>
      row.agent === 'codex' &&
      row.subagent === null &&
      row.sessionId === anchor.sessionId &&
      row.executionHostId === anchor.executionHostId &&
      parseCanonicalCodexRollout(row.filePath)?.namespace === scope.namespace
  )
  return codexConversationPage(mergeCodexPaginatedSessionRows(pages)[0]!)
}

function parseSortTime(updatedAt: string | null, modifiedAt: string): number {
  const time = Date.parse(updatedAt ?? modifiedAt)
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
}

function isNewer(candidate: ContestedPage, best: ContestedPage): boolean {
  if (candidate.time !== best.time) {
    return candidate.time > best.time
  }
  if (candidate.session.messageCount !== best.session.messageCount) {
    return candidate.session.messageCount > best.session.messageCount
  }
  return candidate.filePath < best.filePath
}

function hasConversationPreview(session: AiVaultSession): boolean {
  return session.previewMessages.some(
    (message) => message.role === 'user' || message.role === 'assistant'
  )
}

function earliestCreatedAt(pages: readonly ContestedPage[]): string | null {
  let earliest: string | null = null
  let earliestMs = Number.POSITIVE_INFINITY
  for (const { session } of pages) {
    if (!session.createdAt) {
      continue
    }
    const createdMs = Date.parse(session.createdAt)
    if (Number.isFinite(createdMs) && createdMs < earliestMs) {
      earliest = session.createdAt
      earliestMs = createdMs
    }
  }
  return earliest
}

function resumePlatformForSession(anchor: ContestedPage, location: ContestedPage): NodeJS.Platform {
  if (anchor.session.executionHostPlatform) {
    return anchor.session.executionHostPlatform
  }
  if (anchor.session.executionHostId === LOCAL_EXECUTION_HOST_ID) {
    return process.platform
  }
  if (
    anchor.session.resumeCommand.startsWith('cmd /d /s /c ') ||
    location.session.resumeCommand.startsWith('cmd /d /s /c ') ||
    /^[a-z]:[\\/]|^\\\\/i.test(location.session.cwd ?? anchor.filePath)
  ) {
    return 'win32'
  }
  return 'linux'
}

function mergeThreadPages(pages: readonly ContestedPage[]): {
  latest: AiVaultSession
  merged: AiVaultSession
} {
  let latest = pages[0]
  let oldestPage = pages[0]
  let oldestRoot: ContestedPage | undefined
  let preview: ContestedPage | undefined
  let located: ContestedPage | undefined
  let named: ContestedPage | undefined
  let modeled: ContestedPage | undefined
  let prompted: ContestedPage | undefined
  let messageCount = 0
  let totalTokens = 0

  for (const page of pages) {
    const { session } = page
    if (page !== latest && isNewer(page, latest)) {
      latest = page
    }
    if (page !== oldestPage && isNewer(oldestPage, page)) {
      oldestPage = page
    }
    if (page.isRoot && (!oldestRoot || isNewer(oldestRoot, page))) {
      oldestRoot = page
    }
    if (hasConversationPreview(session) && (!preview || isNewer(page, preview))) {
      preview = page
    }
    if (session.cwd !== null && (!located || isNewer(page, located))) {
      located = page
    }
    if (session.titleKind === 'named' && (!named || isNewer(page, named))) {
      named = page
    }
    if (session.model !== null && (!modeled || isNewer(page, modeled))) {
      modeled = page
    }
    if (session.lastUserPrompt != null && (!prompted || isNewer(page, prompted))) {
      prompted = page
    }
    messageCount += session.messageCount
    totalTokens = Math.max(totalTokens, session.totalTokens)
  }

  // Anchor on the first page: it holds the thread header, so title, first prompt and row id stay stable.
  const anchor = oldestRoot ?? oldestPage
  // A revert starts a page holding only session_meta, so show the last page with a real conversation.
  const shownPreview = preview ?? latest
  // A resumed thread can move; like a single rollout's last turn_context, the newest page says where it runs.
  const location = located ?? anchor
  const titled = anchor.session.titleKind === 'named' ? anchor.session : (named ?? anchor).session
  let branch = location.session.branch
  if (branch === null) {
    let branchPage: ContestedPage | undefined
    for (const page of pages) {
      if (
        page.session.cwd === location.session.cwd &&
        page.session.branch !== null &&
        (!branchPage || isNewer(page, branchPage))
      ) {
        branchPage = page
      }
    }
    branch = branchPage?.session.branch ?? null
  }
  const resumeCommand =
    location.session.cwd === anchor.session.cwd
      ? anchor.session.resumeCommand
      : location.session.codexHome === anchor.session.codexHome
        ? location.session.resumeCommand
        : buildAiVaultResumeCommand({
            agent: 'codex',
            sessionId: anchor.session.sessionId,
            cwd: location.session.cwd,
            platform: resumePlatformForSession(anchor, location),
            codexHome: anchor.session.codexHome
          })
  const previewMessagesTruncated =
    shownPreview.session.previewMessagesTruncated === true || shownPreview !== anchor || !oldestRoot
  const lastUserPrompt = prompted?.session.lastUserPrompt ?? anchor.session.lastUserPrompt
  const {
    cwdAliases: _anchorAliases,
    previewMessagesTruncated: _anchorTruncated,
    lastUserPrompt: _anchorLastUserPrompt,
    ...anchorRow
  } = anchor.session
  return {
    latest: latest.session,
    merged: {
      ...anchorRow,
      filePath: anchor.filePath,
      title: titled.title,
      ...(titled.titleKind ? { titleKind: titled.titleKind } : {}),
      cwd: location.session.cwd,
      ...(location.session.cwdAliases ? { cwdAliases: location.session.cwdAliases } : {}),
      branch,
      createdAt: anchor.session.createdAt ?? earliestCreatedAt(pages),
      updatedAt: latest.updatedAt ?? latest.session.modifiedAt,
      modifiedAt: latest.session.modifiedAt,
      model: modeled?.session.model ?? null,
      // Each page holds only its own messages, but token_count totals are cumulative per thread.
      messageCount,
      totalTokens,
      previewMessages: shownPreview.session.previewMessages,
      ...(previewMessagesTruncated ? { previewMessagesTruncated: true } : {}),
      ...(lastUserPrompt !== undefined ? { lastUserPrompt } : {}),
      resumeCommand
    }
  }
}

/** Codex splits one thread across `rollout-<stamp>-<threadId>[_<rolloutId>]` files; list it once, at its newest page's position. */
export function mergeCodexPaginatedSessionRows(sessions: AiVaultSession[]): AiVaultSession[] {
  const cached = foldedRowsCache.get(sessions)
  if (cached) {
    return cached
  }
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
    foldedRowsCache.set(sessions, sessions)
    return sessions
  }

  const mergedByLatest = new Map<AiVaultSession, AiVaultSession>()
  const folded = new Set<AiVaultSession>()
  for (const candidates of contestedBySessionId.values()) {
    const pagesByScope = new Map<string, ContestedPage[]>()
    for (const session of candidates) {
      const filePath = session.filePath
      const parsed = parseCanonicalCodexRollout(filePath)
      if (!parsed) {
        continue
      }
      const updatedAt = session.updatedAt
      const page: ContestedPage = {
        session,
        filePath,
        updatedAt,
        time: parseSortTime(updatedAt, session.modifiedAt),
        isRoot: parsed.isRoot
      }
      // Native and WSL homes share executionHostId 'local', so the namespace keeps them apart.
      const scope = `${session.executionHostId}\0${parsed.namespace}`
      const pages = pagesByScope.get(scope)
      if (pages) {
        pages.push(page)
      } else {
        pagesByScope.set(scope, [page])
      }
    }
    for (const pages of pagesByScope.values()) {
      if (pages.length < 2) {
        continue
      }
      const { latest, merged } = mergeThreadPages(pages)
      latestConversationPages.set(merged, latest)
      mergedByLatest.set(latest, merged)
      for (const page of pages) {
        if (page.session !== latest) {
          folded.add(page.session)
        }
      }
    }
  }
  if (folded.size === 0) {
    foldedRowsCache.set(sessions, sessions)
    return sessions
  }
  const result: AiVaultSession[] = []
  for (const session of sessions) {
    if (!folded.has(session)) {
      result.push(mergedByLatest.get(session) ?? session)
    }
  }
  foldedRowsCache.set(sessions, result)
  foldedRowsCache.set(result, result)
  return result
}
