import type { ParsedTabReference } from '../../../../../../shared/tab-reference/parsed-tab-reference'
import { createRecognizedPaletteRank } from '../../../../../../shared/palette-match/palette-document'
import {
  createPaletteSearchContext,
  encodePaletteIdentity,
  maxValidPaletteActivityTimestamp,
  preparePaletteActivity,
  type PaletteSearchContext
} from '../../../../../../shared/palette-match/palette-ranking'
import { resolveOriginalPaneTarget } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-original-pane'
import { normalizeRuntimePathSeparators } from '../../../../../../shared/file-access/cross-platform-path'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '../../display/worktree-default-display-name'
import { getUnifiedTabPaletteExecutionHostId } from '../../ownership/unified-tab-host-ownership'
import { maxAgentActivityAt } from './workspace-tab-agent-metadata'
import type { SearchableWorkspaceTab } from './workspace-tab-search-types'
import {
  searchWorkspaceTabs,
  type WorkspaceTabPaletteSearchResult
} from './workspace-tab-palette-results'
import { asOriginalPaneState, type TerminalSessionLookupState } from './open-session-identities'

export {
  collectAllOpenSessionIds,
  type TerminalSessionLookupState
} from './open-session-identities'
export {
  matchBrowserPagesByReference,
  searchBrowserPagesWithReference
} from './tab-reference-browser-match'

const NO_RANGES = [] as const

function equalsIgnoreCase(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase())
}

function normalizePathForMatch(path: string): string {
  const normalized = normalizeRuntimePathSeparators(path.trim())
  // Fold case only on Windows drive-letter paths; preserve case on POSIX filesystems.
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized
}

function matchesTabKind(
  entryContentType: SearchableWorkspaceTab['tab']['contentType'],
  tabKind: ParsedTabReference['tabKind']
): boolean {
  if (!tabKind) {
    return true
  }
  if (tabKind === 'chat') {
    return entryContentType === 'agent-session'
  }
  if (tabKind === 'terminal') {
    return entryContentType === 'terminal'
  }
  if (tabKind === 'editor') {
    return entryContentType !== 'agent-session' && entryContentType !== 'terminal'
  }
  return false
}

function findMatchingTerminalLeafId(
  terminalTabId: string,
  worktreeId: string,
  sessionId: string,
  lookup: TerminalSessionLookupState
): { matched: boolean; leafId: string | null } {
  const paneState = asOriginalPaneState(lookup)

  for (const [paneKey, status] of lookup.agentStatusByPaneKey.entries()) {
    if (
      !equalsIgnoreCase(status.providerSession?.id, sessionId) &&
      !equalsIgnoreCase(status.orcaSessionId, sessionId)
    ) {
      continue
    }
    const target = resolveOriginalPaneTarget({
      state: paneState,
      paneKey,
      worktreeIdHint: status.worktreeId ?? worktreeId,
      tabIdHint: terminalTabId
    })
    if (target) {
      return { matched: true, leafId: target.leafId }
    }
  }

  for (const [paneKey, conversation] of Object.entries(lookup.agentConversationsByPaneKey)) {
    if (!equalsIgnoreCase(conversation.providerSession?.id, sessionId)) {
      continue
    }
    const target = resolveOriginalPaneTarget({
      state: paneState,
      paneKey,
      worktreeIdHint: worktreeId,
      tabIdHint: terminalTabId
    })
    if (target) {
      return { matched: true, leafId: target.leafId }
    }
  }

  for (const [paneKey, sleeping] of Object.entries(lookup.sleepingAgentSessionsByPaneKey)) {
    if (!equalsIgnoreCase(sleeping.providerSession?.id, sessionId)) {
      continue
    }
    const target = resolveOriginalPaneTarget({
      state: paneState,
      paneKey,
      worktreeIdHint: sleeping.worktreeId ?? worktreeId,
      tabIdHint: terminalTabId
    })
    if (target) {
      return { matched: true, leafId: target.leafId }
    }
  }

  return { matched: false, leafId: null }
}

function positionScore(entry: SearchableWorkspaceTab): number {
  const base = entry.worktreeSortIndex * 100 + entry.groupSortIndex * 10 + entry.tabSortIndex
  if (entry.isCurrentTab) {
    return base - 4000
  }
  return entry.isCurrentWorktree ? base - 1000 : base
}

/** Exact ID lookup for open workspace tabs (chat, terminal, editor). */
export function matchWorkspaceTabsByReference(
  entries: readonly SearchableWorkspaceTab[],
  reference: ParsedTabReference,
  lookup: TerminalSessionLookupState,
  context: PaletteSearchContext = createPaletteSearchContext(Date.now())
): WorkspaceTabPaletteSearchResult[] {
  if (reference.tabKind === 'browser') {
    return []
  }
  const normalizedRefPath = reference.filePath ? normalizePathForMatch(reference.filePath) : null
  const results: WorkspaceTabPaletteSearchResult[] = []

  for (const entry of entries) {
    if (!matchesTabKind(entry.tab.contentType, reference.tabKind)) {
      continue
    }

    let matched = equalsIgnoreCase(entry.tab.id, reference.orcaTabId)
    let matchedLeafId: string | null = null

    if (!matched && entry.tab.contentType === 'agent-session') {
      matched = equalsIgnoreCase(entry.tab.entityId, reference.orcaSessionId)
    }

    if (entry.tab.contentType === 'terminal') {
      if (
        !matched &&
        (equalsIgnoreCase(entry.tab.entityId, reference.terminalTabId) ||
          equalsIgnoreCase(entry.tab.entityId, reference.orcaTabId))
      ) {
        matched = true
      }
      if (reference.orcaSessionId) {
        const leafMatch = findMatchingTerminalLeafId(
          entry.tab.entityId,
          entry.worktree.id,
          reference.orcaSessionId,
          lookup
        )
        if (leafMatch.matched) {
          matched = true
          matchedLeafId = leafMatch.leafId
        }
      }
    }

    if (
      !matched &&
      normalizedRefPath &&
      entry.tab.contentType !== 'agent-session' &&
      entry.tab.contentType !== 'terminal'
    ) {
      matched = entry.secondarySearchTexts.some(
        (candidate) => normalizePathForMatch(candidate) === normalizedRefPath
      )
    }

    if (!matched) {
      continue
    }

    const executionHostId = getUnifiedTabPaletteExecutionHostId(entry.tab, entry.worktree)
    const lastActiveAt = maxValidPaletteActivityTimestamp([
      maxAgentActivityAt(entry.agentMetadata),
      entry.tab.lastFocusedAt,
      entry.tab.createdAt
    ])
    const activity = preparePaletteActivity(lastActiveAt, context)
    results.push({
      ...(executionHostId ? { executionHostId } : {}),
      ...(entry.ownerWindowKey ? { ownerWindowKey: entry.ownerWindowKey } : {}),
      ...(matchedLeafId ? { matchedLeafId } : {}),
      paletteIdentity: encodePaletteIdentity([
        'workspace-tab',
        executionHostId ?? '',
        entry.worktree.id,
        entry.tab.id
      ]),
      tabId: entry.tab.id,
      entityId: entry.tab.entityId,
      worktreeId: entry.worktree.id,
      groupId: entry.tab.groupId,
      contentType: entry.tab.contentType,
      occupantAgent: entry.occupantAgent,
      title: entry.title,
      secondaryText: entry.secondaryText,
      secondaryMatches: [],
      repoName: entry.repoName,
      worktreeName: resolveWorktreeDisplayName(entry.worktree),
      branchName: resolveWorktreeBranchLabel(entry.worktree),
      titleRanges: NO_RANGES,
      secondaryRanges: NO_RANGES,
      repoRanges: NO_RANGES,
      worktreeRanges: NO_RANGES,
      branchRanges: NO_RANGES,
      typeAliasMatches: [],
      isCurrentTab: entry.isCurrentTab,
      isCurrentWorktree: entry.isCurrentWorktree,
      score: positionScore(entry),
      qualityClass: 'exact-visible',
      rank: createRecognizedPaletteRank(),
      lastActiveAt: activity.timestamp || null,
      activity
    })
  }

  return results
}

export function searchWorkspaceTabsWithReference(
  entries: readonly SearchableWorkspaceTab[],
  query: string,
  reference: ParsedTabReference | null,
  lookup: TerminalSessionLookupState,
  context: PaletteSearchContext
): WorkspaceTabPaletteSearchResult[] {
  const standard = searchWorkspaceTabs(entries, query, { context })
  if (!reference) {
    return standard
  }
  const refHits = matchWorkspaceTabsByReference(entries, reference, lookup, context)
  if (refHits.length === 0) {
    return standard
  }
  const seen = new Set(refHits.map((hit) => hit.paletteIdentity))
  return [...refHits, ...standard.filter((item) => !seen.has(item.paletteIdentity))]
}
