import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { preserveMissingWorkspaceSessionTerminalBindings } from '../../../persistence/loading-store/workspace-sessions/workspace-session-terminal-binding-replay'
import {
  verifyBindingReplayOracle,
  verifyMembershipRebaseOracle
} from '../../../persistence/loading-store/workspace-sessions/session-save-scoping-oracle'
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
})
