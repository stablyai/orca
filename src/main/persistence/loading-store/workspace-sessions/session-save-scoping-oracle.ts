// Test/e2e full-recompute oracle checks for main-process session-save scoping shortcuts.

import {
  diffJsonValues,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../../runtime/terminal/surface/layout-cache-oracle-gate'
import { sanitizeWorkspaceSessionTerminalRetirements } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import {
  collectMembershipRewrites,
  type MembershipRewrites
} from '../../../runtime/terminal/surface/workspace-session-membership-rewrites'
import { normalizeWorkspaceSessionPaneIdentities } from '../../restoring-sessions/workspace-pane-normalization'
import {
  preserveMissingWorkspaceSessionTerminalBindings,
  type WorkspaceSessionTerminalBindingReplayOptions
} from './workspace-session-terminal-binding-replay'

function membershipChanges(
  from: WorkspaceSessionState,
  to: WorkspaceSessionState
): MembershipRewrites {
  const changes: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
  const worktreeIds = Object.keys({ ...from.tabsByWorktree, ...to.tabsByWorktree })
  const tabIdsOf = (worktreeId: string): string[] =>
    [from, to].flatMap((session) => (session.tabsByWorktree[worktreeId] ?? []).map((tab) => tab.id))
  collectMembershipRewrites(
    from,
    to,
    worktreeIds.map((worktreeId) => ({ worktreeId, tabIds: tabIdsOf(worktreeId) })),
    changes
  )
  return changes
}

/** Verify incremental membership rebase matches a full unshared-reference rebase, and reports what it changed. */
export function verifyMembershipRebaseOracle(
  incoming: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  actual: WorkspaceSessionState,
  actualRewrites?: MembershipRewrites
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !prior ||
    !isMainLayoutCacheOracleEnabled() ||
    Object.keys(incoming.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expected = sanitizeWorkspaceSessionTerminalRetirements(structuredClone(incoming), prior)
  const diffs: string[] = [
    ...diffJsonValues('tabsByWorktree', actual.tabsByWorktree, expected.tabsByWorktree),
    ...diffJsonValues(
      'terminalLayoutsByTabId',
      actual.terminalLayoutsByTabId,
      expected.terminalLayoutsByTabId
    ),
    ...diffJsonValues(
      'terminalTopologyRevisionByRepoId',
      actual.terminalTopologyRevisionByRepoId,
      expected.terminalTopologyRevisionByRepoId
    )
  ]
  // Only compare incarnations when membership was rebased or incarnations did not diverge (deferred incarnation-only edge case).
  const incarnationOnlySkip =
    actual.tabsByWorktree === incoming.tabsByWorktree &&
    incoming.terminalPtyIncarnationsByPaneKey !== prior.terminalPtyIncarnationsByPaneKey
  if (!incarnationOnlySkip) {
    diffs.push(
      ...diffJsonValues(
        'terminalPtyIncarnationsByPaneKey',
        actual.terminalPtyIncarnationsByPaneKey,
        expected.terminalPtyIncarnationsByPaneKey
      )
    )
  }
  // A full rebase also tidies workspaces this save left alone, so compare the tab bars of the ones it changed.
  for (const worktreeId of membershipChanges(prior, incoming).worktreeIds) {
    for (const field of ['unifiedTabs', 'tabGroups', 'tabGroupLayouts'] as const) {
      const path = `${field}[${worktreeId}]`
      diffs.push(
        ...diffJsonValues(path, actual[field]?.[worktreeId], expected[field]?.[worktreeId])
      )
    }
  }
  if (actualRewrites && !actualRewrites.whole) {
    const changes = membershipChanges(incoming, actual)
    for (const field of ['worktreeIds', 'tabIds'] as const) {
      const diff = diffStringSets(`rewrites.${field}`, actualRewrites[field], changes[field])
      if (diff) {
        diffs.push(diff)
      }
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'main-membership-rebase-parity',
      `workspaces=${Object.keys(incoming.tabsByWorktree ?? {}).length}`,
      diffs
    )
  }
}

/** Verify skipped normalized layouts truly need no normalization, aliases, or requested lease remaps. */
export function verifyPaneNormalizationOracle(
  actual: ReturnType<typeof normalizeWorkspaceSessionPaneIdentities>,
  priorLayoutsByTabId: Record<string, TerminalLayoutSnapshot> | undefined,
  remapTabIds: ReadonlySet<string> | undefined
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    Object.keys(actual.session.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const recheck = normalizeWorkspaceSessionPaneIdentities(
    actual.session,
    priorLayoutsByTabId ?? {},
    { skipUnchangedNormalized: false, remapTabIds, registerAliases: false }
  )
  const diffs: string[] = []
  if (recheck.changed) {
    diffs.push(`recheck.changed=true for tabs=${JSON.stringify(recheck.changedTabIds)}`)
  }
  if (recheck.legacyPaneKeyAliasEntries.length > 0) {
    diffs.push(
      `recheck.legacyPaneKeyAliasEntries=${recheck.legacyPaneKeyAliasEntries.length} (expected 0)`
    )
  }
  diffs.push(
    ...diffJsonValues(
      'terminalLayoutsByTabId',
      actual.session.terminalLayoutsByTabId,
      recheck.session.terminalLayoutsByTabId
    )
  )
  for (const tabId of remapTabIds ?? []) {
    const actualInputMap = actual.leafIdByInputLeafIdByTabId.get(tabId)
    const expectedInputMap = recheck.leafIdByInputLeafIdByTabId.get(tabId)
    diffs.push(
      ...diffJsonValues(
        `leafIdByInputLeafIdByTabId[${tabId}]`,
        actualInputMap ? Object.fromEntries(actualInputMap) : undefined,
        expectedInputMap ? Object.fromEntries(expectedInputMap) : undefined
      )
    )
    const actualPtyMap = actual.leafIdByPtyIdByTabId.get(tabId)
    const expectedPtyMap = recheck.leafIdByPtyIdByTabId.get(tabId)
    diffs.push(
      ...diffJsonValues(
        `leafIdByPtyIdByTabId[${tabId}]`,
        actualPtyMap ? Object.fromEntries(actualPtyMap) : undefined,
        expectedPtyMap ? Object.fromEntries(expectedPtyMap) : undefined
      )
    )
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'main-pane-normalization-parity',
      `tabs=${Object.keys(actual.session.terminalLayoutsByTabId ?? {}).length}`,
      diffs
    )
  }
}

/** Verify binding replay identity shortcuts match an unshared-reference full replay. */
export function verifyBindingReplayOracle(
  inputSession: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  bindingRecovery: Parameters<typeof preserveMissingWorkspaceSessionTerminalBindings>[2],
  actual: WorkspaceSessionState,
  options?: WorkspaceSessionTerminalBindingReplayOptions
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !prior ||
    !isMainLayoutCacheOracleEnabled() ||
    Object.keys(inputSession.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expected = preserveMissingWorkspaceSessionTerminalBindings(
    structuredClone(inputSession),
    prior,
    bindingRecovery,
    options
  )
  const diffs = [
    ...diffJsonValues('tabsByWorktree', actual.tabsByWorktree, expected.tabsByWorktree),
    ...diffJsonValues(
      'terminalLayoutsByTabId',
      actual.terminalLayoutsByTabId,
      expected.terminalLayoutsByTabId
    )
  ]
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'main-binding-replay-parity',
      `workspaces=${Object.keys(inputSession.tabsByWorktree ?? {}).length}`,
      diffs
    )
  }
}

/** Verify cached row ordering matches uncached full row ordering. */
export function verifyRowOrderOracle(
  inputSession: WorkspaceSessionState,
  actual: WorkspaceSessionState,
  actualReordered?: ReadonlySet<string>
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    Object.keys(inputSession.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expectedReordered = new Set<string>()
  const expected = orderTerminalRowsByTabGroups(inputSession, expectedReordered)
  const diffs = diffJsonValues('tabsByWorktree', actual.tabsByWorktree, expected.tabsByWorktree)
  if (actualReordered) {
    const reorderedDiff = diffStringSets('reordered', actualReordered, expectedReordered)
    if (reorderedDiff) {
      diffs.push(reorderedDiff)
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'main-row-order-parity',
      `workspaces=${Object.keys(inputSession.tabsByWorktree ?? {}).length}`,
      diffs
    )
  }
}
