import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  diffJsonValues,
  diffStringSets,
  LAYOUT_CACHE_ORACLE_ENV
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { preserveMissingWorkspaceSessionTerminalBindings } from '../../../persistence/loading-store/workspace-sessions/workspace-session-terminal-binding-replay'
import {
  verifyBindingReplayOracle,
  verifyMembershipRebaseOracle,
  verifyPaneNormalizationOracle,
  verifyRowOrderOracle
} from '../../../persistence/loading-store/workspace-sessions/session-save-scoping-oracle'
import { normalizeWorkspaceSessionPaneIdentities } from '../../../persistence/restoring-sessions/workspace-pane-normalization'
import type { MembershipRewrites } from './workspace-session-membership-rewrites'
import { rebaseWorkspaceSessionTerminalMembership } from './workspace-session-terminal-membership-authority'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_3 = '33333333-3333-4333-8333-333333333333'

function makeTerminalTab(
  worktreeId: string,
  id: string,
  ptyId: string | null = null,
  sortOrder = 0
): TerminalTab {
  return {
    id,
    ptyId,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1
  }
}

function makeUnifiedTerminalTab(worktreeId: string, id: string, sortOrder = 0): Tab {
  return {
    id,
    entityId: id,
    worktreeId,
    groupId: 'grp-1',
    contentType: 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: 1
  }
}

function makeSplitLayout(
  firstLeaf = LEAF_1,
  secondLeaf = LEAF_2,
  ptyIdsByLeafId: Record<string, string> = { [firstLeaf]: 'pty-1', [secondLeaf]: 'pty-2' }
): TerminalLayoutSnapshot {
  return {
    root: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', leafId: firstLeaf },
      second: { type: 'leaf', leafId: secondLeaf }
    },
    activeLeafId: firstLeaf,
    expandedLeafId: null,
    ptyIdsByLeafId
  }
}

function makeSingleLayout(
  leafId = LEAF_3,
  ptyIdsByLeafId?: Record<string, string>
): TerminalLayoutSnapshot {
  return {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ...(ptyIdsByLeafId ? { ptyIdsByLeafId } : {})
  }
}

function collectLeafIds(node: TerminalLayoutSnapshot['root']): Set<string> {
  const ids = new Set<string>()
  const visit = (current: TerminalLayoutSnapshot['root']): void => {
    if (!current) {
      return
    }
    if (current.type === 'leaf') {
      ids.add(current.leafId)
      return
    }
    visit(current.first)
    visit(current.second)
  }
  visit(node)
  return ids
}

describe('main session-save scoping oracle parity', () => {
  let prevOracle: string | undefined

  beforeEach(() => {
    prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
  })

  afterEach(() => {
    if (prevOracle === undefined) {
      delete process.env[LAYOUT_CACHE_ORACLE_ENV]
    } else {
      process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
    }
  })

  it.each(['a-before-b', 'b-before-a'] as const)(
    'membership rebase does not delete an unchanged sibling workspace split when a stale duplicate is rejected (%s)',
    (order) => {
      const wtA = 'repo-1::/wt-a'
      const wtB = 'repo-1::/wt-b'
      const sharedTab = makeTerminalTab(wtB, 'tab-shared', 'pty-1')
      const deadTab = makeTerminalTab(wtA, 'tab-dead', 'pty-dead')
      const splitLayout = makeSplitLayout()
      const deadLayout = makeSingleLayout(LEAF_3, { [LEAF_3]: 'pty-dead' })
      const priorTabsByWorktree =
        order === 'a-before-b'
          ? { [wtA]: [], [wtB]: [sharedTab] }
          : { [wtB]: [sharedTab], [wtA]: [] }
      const priorUnifiedTabs =
        order === 'a-before-b'
          ? { [wtA]: [], [wtB]: [makeUnifiedTerminalTab(wtB, sharedTab.id)] }
          : { [wtB]: [makeUnifiedTerminalTab(wtB, sharedTab.id)], [wtA]: [] }
      const priorTabGroups: Record<string, TabGroup[]> =
        order === 'a-before-b'
          ? {
              [wtA]: [],
              [wtB]: [
                {
                  id: 'grp-b',
                  worktreeId: wtB,
                  activeTabId: sharedTab.id,
                  tabOrder: [sharedTab.id]
                }
              ]
            }
          : {
              [wtB]: [
                {
                  id: 'grp-b',
                  worktreeId: wtB,
                  activeTabId: sharedTab.id,
                  tabOrder: [sharedTab.id]
                }
              ],
              [wtA]: []
            }
      const priorActiveTab =
        order === 'a-before-b'
          ? { [wtA]: null, [wtB]: sharedTab.id }
          : { [wtB]: sharedTab.id, [wtA]: null }

      const prior: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        terminalTopologyRevisionByRepoId: { 'repo-1': 5 },
        tabsByWorktree: priorTabsByWorktree,
        unifiedTabs: priorUnifiedTabs,
        tabGroups: priorTabGroups,
        activeTabIdByWorktree: priorActiveTab,
        terminalLayoutsByTabId: { [sharedTab.id]: splitLayout }
      }

      // Incoming stale partial update claims B's tab-shared AND a dead tab inside A while keeping B reference-identical.
      const incomingTabsByWorktree =
        order === 'a-before-b'
          ? {
              [wtA]: [{ ...sharedTab, worktreeId: wtA }, deadTab],
              [wtB]: prior.tabsByWorktree[wtB]!
            }
          : {
              [wtB]: prior.tabsByWorktree[wtB]!,
              [wtA]: [{ ...sharedTab, worktreeId: wtA }, deadTab]
            }
      const incoming: WorkspaceSessionState = {
        ...prior,
        terminalTopologyRevisionByRepoId: { 'repo-1': 4 },
        tabsByWorktree: incomingTabsByWorktree,
        terminalLayoutsByTabId: {
          [sharedTab.id]: splitLayout,
          [deadTab.id]: deadLayout
        }
      }

      const rewrites: MembershipRewrites = {
        worktreeIds: new Set(),
        tabIds: new Set(),
        whole: false
      }
      const result = rebaseWorkspaceSessionTerminalMembership(incoming, prior, rewrites)
      verifyMembershipRebaseOracle(incoming, prior, result, rewrites)

      expect(result.tabsByWorktree[wtA]).toEqual([])
      expect(result.tabsByWorktree[wtB]).toEqual([sharedTab])
      // Sibling B's live 2-pane split and both PTY bindings must survive rejection of A's duplicate claim.
      expect(result.terminalLayoutsByTabId[sharedTab.id]).toEqual(splitLayout)
      // Truly dead tab owned by no authoritative workspace must still be removed.
      expect(result.terminalLayoutsByTabId[deadTab.id]).toBeUndefined()
      expect(rewrites.worktreeIds.has(wtA)).toBe(true)
    }
  )

  it('binding replay does not resolve worktreeId from priorTabs for a workspace replaced in nextTabs', () => {
    const wtA = 'repo-1::/wt-a'
    const wtB = 'repo-1::/wt-b'
    const tabRemoved = makeTerminalTab(wtA, 'tab-removed', 'pty-removed')
    const tabLive = makeTerminalTab(wtB, 'tab-live', 'pty-live')

    const prior: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [wtA]: [tabRemoved],
        [wtB]: [tabLive]
      },
      terminalLayoutsByTabId: {
        [tabRemoved.id]: makeSingleLayout(LEAF_1, { [LEAF_1]: 'pty-removed' }),
        [tabLive.id]: makeSingleLayout(LEAF_2, { [LEAF_2]: 'pty-live' })
      }
    }

    // wtA is replaced with [] in nextTabs, while nextLayouts still holds a stale layout entry for tab-removed.
    const next: WorkspaceSessionState = {
      ...prior,
      tabsByWorktree: {
        [wtA]: [],
        [wtB]: prior.tabsByWorktree[wtB]!
      },
      terminalLayoutsByTabId: {
        [tabRemoved.id]: makeSingleLayout(LEAF_1, {}),
        [tabLive.id]: prior.terminalLayoutsByTabId[tabLive.id]!
      }
    }

    const seenWorktreeIds: (string | undefined)[] = []
    const recovery = {
      getTerminalLayoutLeafIds: collectLeafIds,
      getConnectionIdForWorktree: () => null,
      isRestorablePtyBinding: ({ worktreeId }: { worktreeId?: string }) => {
        seenWorktreeIds.push(worktreeId)
        return worktreeId === wtA
      },
      hasRestorableSshRemotePtyLease: () => false
    }
    const result = preserveMissingWorkspaceSessionTerminalBindings(next, prior, recovery)
    verifyBindingReplayOracle(
      next,
      prior,
      { ...recovery, isRestorablePtyBinding: ({ worktreeId }) => worktreeId === wtA },
      result
    )

    // Under { ...priorTabs, ...nextTabs }, wtA was replaced by [], so tab-removed has no worktree owner.
    expect(seenWorktreeIds).toEqual([undefined])
    expect(result.terminalLayoutsByTabId[tabRemoved.id]?.ptyIdsByLeafId).toEqual({})
  })

  it('normalization shortcut matches full recompute across unchanged, edited, legacy, and remapTabIds layouts', () => {
    const wtA = 'repo-1::/wt-a'
    const wtB = 'repo-1::/wt-b'
    const tabUnchanged = makeTerminalTab(wtA, 'tab-unchanged', 'pty-1')
    const tabEdited = makeTerminalTab(wtA, 'tab-edited', 'pty-2')
    const tabLegacy = makeTerminalTab(wtB, 'tab-legacy', 'pty-legacy')

    const initial: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [wtA]: [tabUnchanged, tabEdited], [wtB]: [tabLegacy] },
      terminalLayoutsByTabId: {
        [tabUnchanged.id]: makeSplitLayout(LEAF_1, LEAF_2),
        [tabEdited.id]: makeSingleLayout(LEAF_3, { [LEAF_3]: 'pty-2' })
      }
    }

    // First normalization seeds normalizedSnapshots + normalizedLayoutRecords WeakSets.
    const first = normalizeWorkspaceSessionPaneIdentities(initial, {}, { registerAliases: false })

    // 1. Whole-record identity skip matches full recompute.
    const wholeFast = normalizeWorkspaceSessionPaneIdentities(
      first.session,
      first.session.terminalLayoutsByTabId,
      { skipUnchangedNormalized: true, registerAliases: false }
    )
    const wholeFull = normalizeWorkspaceSessionPaneIdentities(
      first.session,
      first.session.terminalLayoutsByTabId,
      { skipUnchangedNormalized: false, registerAliases: false }
    )
    expect(diffJsonValues('whole.session', wholeFast.session, wholeFull.session)).toEqual([])
    expect(wholeFast.changed).toBe(wholeFull.changed)
    expect(wholeFast.changedTabIds).toEqual(wholeFull.changedTabIds)

    // 2. Partial update: unchanged tab skipped, edited + legacy tabs normalized, remapTabIds honored.
    const nextSession: WorkspaceSessionState = {
      ...first.session,
      terminalLayoutsByTabId: {
        [tabUnchanged.id]: first.session.terminalLayoutsByTabId[tabUnchanged.id]!,
        [tabEdited.id]: makeSingleLayout(LEAF_3, { [LEAF_3]: 'pty-2-rebound' }),
        [tabLegacy.id]: {
          root: { type: 'leaf', leafId: 'pane:legacy-1' },
          activeLeafId: 'pane:legacy-1',
          expandedLeafId: null,
          ptyIdsByLeafId: { 'pane:legacy-1': 'pty-legacy' }
        }
      }
    }
    const remapTabIds = new Set([tabUnchanged.id])
    const partialFast = normalizeWorkspaceSessionPaneIdentities(
      nextSession,
      first.session.terminalLayoutsByTabId,
      { skipUnchangedNormalized: true, remapTabIds, registerAliases: false }
    )
    verifyPaneNormalizationOracle(partialFast, first.session.terminalLayoutsByTabId, remapTabIds)
    const partialFull = normalizeWorkspaceSessionPaneIdentities(
      nextSession,
      first.session.terminalLayoutsByTabId,
      { skipUnchangedNormalized: false, remapTabIds, registerAliases: false }
    )

    expect(partialFast.changed).toBe(partialFull.changed)
    expect(partialFast.changedTabIds).toEqual(partialFull.changedTabIds)
    expect(partialFast.leafIdByPtyIdByTabId.get(tabUnchanged.id)).toEqual(
      partialFull.leafIdByPtyIdByTabId.get(tabUnchanged.id)
    )
    expect(partialFast.legacyPaneKeyAliasEntries.map((e) => e.legacyPaneKey)).toEqual(
      partialFull.legacyPaneKeyAliasEntries.map((e) => e.legacyPaneKey)
    )
  })

  it('row-order WeakMap shortcut matches full recompute across unchanged, reordered, and added workspaces', () => {
    const wtA = 'repo-1::/wt-a'
    const wtB = 'repo-1::/wt-b'
    const wtC = 'repo-1::/wt-c'
    const a1 = makeTerminalTab(wtA, 'a1', null, 0)
    const a2 = makeTerminalTab(wtA, 'a2', null, 1)
    const b1 = makeTerminalTab(wtB, 'b1', null, 0)
    const b2 = makeTerminalTab(wtB, 'b2', null, 1)
    const c1 = makeTerminalTab(wtC, 'c1', null, 0)
    const c2 = makeTerminalTab(wtC, 'c2', null, 1)

    const initial: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [wtA]: [a1, a2], [wtB]: [b1, b2] },
      unifiedTabs: {
        [wtA]: [makeUnifiedTerminalTab(wtA, 'a1', 0), makeUnifiedTerminalTab(wtA, 'a2', 1)],
        [wtB]: [makeUnifiedTerminalTab(wtB, 'b1', 0), makeUnifiedTerminalTab(wtB, 'b2', 1)]
      },
      tabGroups: {
        [wtA]: [{ id: 'g-a', worktreeId: wtA, activeTabId: 'a2', tabOrder: ['a2', 'a1'] }],
        [wtB]: [{ id: 'g-b', worktreeId: wtB, activeTabId: 'b1', tabOrder: ['b1', 'b2'] }]
      }
    }

    const prior = orderTerminalRowsByTabGroups(initial)

    // Step 1: Completely unchanged session hits top-level shortcut.
    const unchangedReordered = new Set<string>()
    const unchangedExpectedReordered = new Set<string>()
    const unchangedFast = orderTerminalRowsByTabGroups(prior, unchangedReordered, prior)
    const unchangedFull = orderTerminalRowsByTabGroups(prior, unchangedExpectedReordered)
    expect(
      diffJsonValues('unchanged', unchangedFast.tabsByWorktree, unchangedFull.tabsByWorktree)
    ).toEqual([])
    expect(
      diffStringSets('unchanged.reordered', unchangedReordered, unchangedExpectedReordered)
    ).toBeNull()

    // Step 2: Reorder wtB and add wtC while wtA remains reference-identical to prior.
    const next: WorkspaceSessionState = {
      ...prior,
      tabsByWorktree: {
        [wtA]: prior.tabsByWorktree[wtA]!,
        [wtB]: prior.tabsByWorktree[wtB]!,
        [wtC]: [c1, c2]
      },
      unifiedTabs: {
        ...prior.unifiedTabs,
        [wtC]: [makeUnifiedTerminalTab(wtC, 'c1', 0), makeUnifiedTerminalTab(wtC, 'c2', 1)]
      },
      tabGroups: {
        [wtA]: prior.tabGroups![wtA]!,
        [wtB]: [{ id: 'g-b', worktreeId: wtB, activeTabId: 'b2', tabOrder: ['b2', 'b1'] }],
        [wtC]: [{ id: 'g-c', worktreeId: wtC, activeTabId: 'c2', tabOrder: ['c2', 'c1'] }]
      }
    }
    const fastReordered = new Set<string>()
    const fullReordered = new Set<string>()
    const fastResult = orderTerminalRowsByTabGroups(next, fastReordered, prior)
    verifyRowOrderOracle(next, fastResult, fastReordered)
    const fullResult = orderTerminalRowsByTabGroups(next, fullReordered)
    expect(diffJsonValues('step2', fastResult.tabsByWorktree, fullResult.tabsByWorktree)).toEqual(
      []
    )
    expect(diffStringSets('step2.reordered', fastReordered, fullReordered)).toBeNull()
    expect([...fastReordered].sort()).toEqual([wtB, wtC])
  })

  it('membership rebase oracle matches for an emptied workspace with omitted maps and empty incarnations', () => {
    const wt = 'repo-1::/wt-empty'
    const prior: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [wt]: [] },
      unifiedTabs: {},
      tabGroups: {},
      terminalTopologyRevisionByRepoId: { 'repo-1': 1 },
      terminalPtyIncarnationsByPaneKey: {}
    }
    const incoming: WorkspaceSessionState = { ...prior }
    const rewrites: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
    const actual = rebaseWorkspaceSessionTerminalMembership(incoming, prior, rewrites)
    expect(() => verifyMembershipRebaseOracle(incoming, prior, actual, rewrites)).not.toThrow()
    expect(actual.terminalPtyIncarnationsByPaneKey).toEqual({})
    expect([...rewrites.worktreeIds]).toEqual([])
  })

  it('membership report leaves out an untouched workspace saved before its window reported a selection', () => {
    const wtA = 'repo-1::/wt-a'
    const wtB = 'repo-1::/wt-b'
    const prior: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      terminalTopologyRevisionByRepoId: { 'repo-1': 1 },
      tabsByWorktree: { [wtA]: [], [wtB]: [makeTerminalTab(wtB, 'tab-b')] },
      unifiedTabs: { [wtB]: [makeUnifiedTerminalTab(wtB, 'tab-b')] },
      tabGroups: {
        [wtB]: [{ id: 'grp-1', worktreeId: wtB, activeTabId: null, tabOrder: ['tab-b'] }]
      }
    }
    const incoming: WorkspaceSessionState = {
      ...prior,
      tabsByWorktree: { ...prior.tabsByWorktree, [wtA]: [makeTerminalTab(wtA, 'tab-stale')] }
    }
    const rewrites: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
    const actual = rebaseWorkspaceSessionTerminalMembership(incoming, prior, rewrites)

    expect([...rewrites.worktreeIds]).toEqual([wtA])
    expect(() => verifyMembershipRebaseOracle(incoming, prior, actual, rewrites)).not.toThrow()

    // A workspace the save did change must still be reported.
    rewrites.worktreeIds.delete(wtA)
    expect(() => verifyMembershipRebaseOracle(incoming, prior, actual, rewrites)).toThrow(
      /missing from incremental=\["repo-1::\/wt-a"\]/
    )
  })

  it('catches a skipped tab group cleanup in a workspace the save changed', () => {
    const wtA = 'repo-1::/wt-a'
    const group = { id: 'grp-1', worktreeId: wtA, activeTabId: 'tab-a', tabOrder: ['tab-a'] }
    const prior: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      terminalTopologyRevisionByRepoId: { 'repo-1': 1 },
      tabsByWorktree: { [wtA]: [makeTerminalTab(wtA, 'tab-a')] },
      unifiedTabs: { [wtA]: [makeUnifiedTerminalTab(wtA, 'tab-a')] },
      tabGroups: { [wtA]: [group] }
    }
    const incoming: WorkspaceSessionState = {
      ...prior,
      tabGroups: { [wtA]: [{ ...group, activeTabId: 'tab-gone', tabOrder: ['tab-a', 'tab-gone'] }] }
    }
    const rewrites: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
    const actual = rebaseWorkspaceSessionTerminalMembership(incoming, prior, rewrites)

    expect(actual.tabGroups?.[wtA]).toEqual([group])
    expect(() => verifyMembershipRebaseOracle(incoming, prior, actual, rewrites)).not.toThrow()

    // The save skipped the workspace altogether: nothing cleaned up, nothing reported.
    const nothing: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
    expect(() => verifyMembershipRebaseOracle(incoming, prior, incoming, nothing)).toThrow(
      /tabGroups\[repo-1::\/wt-a\]/
    )
  })
})
