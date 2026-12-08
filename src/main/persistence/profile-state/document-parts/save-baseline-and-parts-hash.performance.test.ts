// Perf contract + full-recompute oracle for PR 3: cached UTF-8 chunk hashing, save-baseline subtree reuse,
// incremental terminal-owner conflict index, stamped reused-ID unbinding, and runtime-owned PTY candidate cache.

import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-patch-lineage'
import {
  collectTerminalLeafOwners,
  findTerminalBindingConflict,
  isSameTerminal,
  type TerminalSessionPartition
} from '../../../../shared/workspace-layout/terminal-topology/terminal-owner-invariants'
import { clearPartitionOwnerIndexCache } from '../../../../shared/workspace-layout/terminal-topology/terminal-owner-index'
import { WorkspaceSessionSaveBaseline } from '../../loading-store/profile-writing/workspace-session-save-baseline'
import { captureSelectiveDomainSave } from '../../loading-store/profile-writing/worktree-meta-entry-serialization-cache'
import {
  invalidateWorktreeIdentityAliasesIndex,
  trackIndexedWorktreeIdentityAliasesRecord
} from '../../loading-store/worktree-metadata/worktree-meta-structure-index'
import { projectWorktreeMetaByIdentityOntoLocators } from '../../loading-store/worktree-metadata/worktree-meta-alias-projection'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { reusedTerminalIdUnbinding } from '../../loading-store/terminal-bindings/reused-terminal-id-unbind'
import { resolveTerminalSessionWorktreeId } from '../../../runtime/workspaces/catalog/runtime-worktree-path-identity'
import {
  PartitionRuntimeOwnedPtyCandidateCache,
  RuntimeOwnedPtyCandidateCache
} from '../../../runtime/session-lifecycle/projection/runtime-owned-pty-candidate-cache'
import {
  prepareProfileStateDomainPatches,
  type ProfileStateDomainPatchOperation
} from '../documents/profile-state-domain-patches'
import { PROFILE_STATE_PART_ORDINAL_GAP } from './profile-state-document-part-ordinals'
import type { StoredPartRow } from './profile-state-document-parts-storage'
import {
  applyPatchToPartsTree,
  isPartsNode,
  partsLeaf,
  partsTreeFromStoredParts,
  partsTreeParts
} from './profile-state-parts-tree'
import { computeMinMutatedOrdinal, hashPartsTreeIncremental } from './profile-state-parts-tree-hash'
import { hashPartsTree } from './profile-state-parts-tree-storage'
import { planNestedAppendOrdinals } from './profile-state-parts-tree-nested-append'

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`
}

function buildPartsTree(entriesPerMap: number) {
  const parts: { path: string[]; leaf: ReturnType<typeof partsLeaf> }[] = [
    { path: ['activeWorktreeId'], leaf: partsLeaf(JSON.stringify('wt-0')) }
  ]
  for (const mapName of ['tabsByWorktree', 'terminalLayoutsByTabId', 'unifiedTabs']) {
    for (let i = 0; i < entriesPerMap; i++) {
      parts.push({
        path: [mapName, `key-${i}`],
        leaf: partsLeaf(JSON.stringify({ id: `key-${i}`, n: i, payload: 'x'.repeat(80) }))
      })
    }
  }
  const root = partsTreeFromStoredParts(parts)
  const rows = new Map<string, StoredPartRow>()
  let ordinal = 0
  for (const part of partsTreeParts(root)) {
    rows.set(part.key, { ordinal, hash: part.hash })
    ordinal += PROFILE_STATE_PART_ORDINAL_GAP
  }
  return { root, rows, maxOrdinal: ordinal - PROFILE_STATE_PART_ORDINAL_GAP }
}

function bruteForceConflict(
  binding: { tabId: string; leafId: string; ptyId: string; incarnationId?: string },
  hostId: string,
  partitions: readonly TerminalSessionPartition[]
) {
  for (const partition of partitions) {
    for (const owner of collectTerminalLeafOwners(partition)) {
      if (owner.leafId === binding.leafId) {
        if (owner.tab.id !== binding.tabId) {
          return {
            reason:
              partition.hostId === hostId ? 'leaf_in_other_tab' : 'leaf_in_other_tab_on_other_host',
            owner
          }
        }
      } else if (isSameTerminal(owner, binding)) {
        return { reason: 'pty_bound_to_other_leaf', owner }
      }
    }
  }
  return null
}

function makeLargeSession(count: number, prefix: string): WorkspaceSessionState {
  const session = getDefaultWorkspaceSession()
  session.activeWorktreeId = `${prefix}::/wt-0`
  session.activeTabIdByWorktree = {}
  session.terminalLayoutsByTabId = {}
  session.terminalPtyIncarnationsByPaneKey = {}
  for (let i = 0; i < count; i++) {
    const wt = `${prefix}::/wt-${i}`
    const tabId = uuid(1000 + i)
    const leafA = uuid(100_000 + i * 2)
    const leafB = uuid(100_000 + i * 2 + 1)
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        worktreeId: wt,
        title: `Tab ${i}`,
        customTitle: null,
        color: null,
        ptyId: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.activeTabIdByWorktree[wt] = tabId
    session.terminalLayoutsByTabId[tabId] = {
      root: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', leafId: leafA },
        second: { type: 'leaf', leafId: leafB }
      },
      activeLeafId: leafA,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
  }
  return session
}

describe('PR 3 perf contracts and full-recompute oracles', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'cached UTF-8 chunk hashing matches hashPartsTree oracle across updates, appends, removals, and reorders',
    () => {
      const { root, rows, maxOrdinal: initialMax } = buildPartsTree(4000)
      let maxOrdinal = initialMax
      let checkpoints = hashPartsTreeIncremental(root, rows).checkpoints
      const layoutsNode = root.children['terminalLayoutsByTabId']!
      expect(isPartsNode(layoutsNode)).toBe(true)
      if (!isPartsNode(layoutsNode)) {
        return
      }
      expect(layoutsNode.chunkBuffers?.length).toBeGreaterThan(20)
      const untouchedChunk5 = layoutsNode.chunkBuffers![5]
      expect(untouchedChunk5).toBeInstanceOf(Buffer)

      const applyAndVerify = (ops: ProfileStateDomainPatchOperation[]) => {
        const prepared = prepareProfileStateDomainPatches([
          {
            domain: 'workspaceSession',
            operations: ops
          }
        ])[0]!
        const applied = applyPatchToPartsTree(root, prepared, 2)
        const minOrdinal = computeMinMutatedOrdinal(rows, applied.leafDelta)
        const hashed = hashPartsTreeIncremental(root, rows, checkpoints, minOrdinal)
        expect(hashed.contentHash).toBe(hashPartsTree(root))
        checkpoints = hashed.checkpoints
        if (applied.leafDelta) {
          const plan = planNestedAppendOrdinals(rows, applied.leafDelta.nestedAppends, maxOrdinal)
          expect(plan).toBeDefined()
          for (const [k, leaf] of applied.leafDelta.updated) {
            rows.set(k, { ordinal: rows.get(k)!.ordinal, hash: leaf.hash })
          }
          for (let i = 0; i < applied.leafDelta.nestedAppends.length; i++) {
            const entry = applied.leafDelta.nestedAppends[i]!
            rows.set(entry.key, { ordinal: plan!.ordinals[i]!, hash: entry.leaf.hash })
          }
          maxOrdinal = plan!.maxOrdinal
          for (const k of applied.leafDelta.removed) {
            rows.delete(k)
          }
        }
      }

      // In-place update at key-0 must keep chunk 5 intact and match full oracle hash.
      applyAndVerify([
        {
          kind: 'set',
          path: ['terminalLayoutsByTabId', 'key-0'],
          payload: JSON.stringify({ id: 'key-0', n: 999, payload: 'y'.repeat(80) })
        }
      ])
      expect(layoutsNode.chunkBuffers![5]).toBe(untouchedChunk5)

      // Nested append at tail + root scalar update (forces hash from ordinal 0 across all 12,000 leaves).
      const start = performance.now()
      for (let i = 0; i < 8; i++) {
        applyAndVerify([
          { kind: 'set', path: ['activeWorktreeId'], payload: JSON.stringify(`wt-${i + 1}`) },
          {
            kind: 'set',
            path: ['terminalLayoutsByTabId', `new-key-${i}`],
            payload: JSON.stringify({ id: `new-key-${i}`, n: i })
          }
        ])
      }
      const elapsedMs = performance.now() - start
      expect(layoutsNode.chunkBuffers![5]).toBe(untouchedChunk5)
      expect(elapsedMs).toBeLessThan(1500)

      // Tail removal preserves prefix chunk buffers (O(1) on closePane) and matches full oracle hash.
      applyAndVerify([{ kind: 'remove', path: ['terminalLayoutsByTabId', 'new-key-7'] }])
      expect(layoutsNode.chunkBuffers![5]).toBe(untouchedChunk5)

      // Interior removal at key-10 preserves chunks before index 10 and still matches full oracle hash.
      applyAndVerify([{ kind: 'remove', path: ['terminalLayoutsByTabId', 'key-10'] }])
      expect(layoutsNode.chunkBuffers![5]).toBeInstanceOf(Buffer)
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'WorkspaceSessionSaveBaseline reuses unchanged subtrees and matches full-snapshot oracle patches',
    () => {
      const fast = new WorkspaceSessionSaveBaseline({ reuseUnchangedSubtrees: true })
      const oracle = new WorkspaceSessionSaveBaseline({ reuseUnchangedSubtrees: false })
      let session = makeLargeSession(1500, 'repo-a')

      const bootFast = fast.capture('workspaceSession', session, 'whole')
      const bootOracle = oracle.capture('workspaceSession', session, 'whole')
      fast.acknowledge([bootFast.candidate])
      oracle.acknowledge([bootOracle.candidate])
      const prevTabsNode =
        bootFast.candidate.node!.children![bootFast.candidate.node!.keys!.indexOf('tabsByWorktree')]

      for (let i = 0; i < 10; i++) {
        const tabId = uuid(1000 + i)
        const next: WorkspaceSessionState = {
          ...session,
          activeWorktreeId: `repo-a::/wt-${i}`,
          terminalLayoutsByTabId: {
            ...session.terminalLayoutsByTabId,
            [tabId]: {
              ...session.terminalLayoutsByTabId[tabId]!,
              ptyIdsByLeafId: { [uuid(100_000 + i * 2)]: `pty-${i}` }
            }
          },
          terminalPtyIncarnationsByPaneKey: {
            ...session.terminalPtyIncarnationsByPaneKey,
            [`${tabId}:${uuid(100_000 + i * 2)}`]: `inc-${i}`
          }
        }
        const f = fast.capture('workspaceSession', next, 'patch')
        const o = oracle.capture('workspaceSession', next, 'patch')
        expect(f.patch).toEqual(o.patch)
        // Untouched top-level map reuses the exact previous SavedNode reference.
        const nextTabsNode =
          f.candidate.node!.children![f.candidate.node!.keys!.indexOf('tabsByWorktree')]
        expect(nextTabsNode).toBe(prevTabsNode)
        fast.acknowledge([f.candidate])
        oracle.acknowledge([o.candidate])
        session = next
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'incremental terminal-owner index, reusedTerminalIdUnbinding, identity index, and candidate cache match full-scan oracles',
    () => {
      clearPartitionOwnerIndexCache()
      let local = makeLargeSession(600, 'repo-local')
      const remote = makeLargeSession(300, 'repo-ssh')
      const partitions = (): TerminalSessionPartition[] => [
        { hostId: 'local', session: local },
        { hostId: 'ssh:host-1', session: remote }
      ]

      const tab0 = uuid(1000)
      const leaf0A = uuid(100_000)
      const leaf0B = uuid(100_001)
      const tab1 = uuid(1001)
      const leaf1A = uuid(100_002)

      const assertConflictMatchesOracle = (binding: {
        tabId: string
        leafId: string
        ptyId: string
        incarnationId?: string
      }) => {
        const indexed = findTerminalBindingConflict(binding, 'local', partitions())
        const expected = bruteForceConflict(binding, 'local', partitions())
        expect(indexed).toEqual(expected)
      }

      // Clean bind (no conflict)
      assertConflictMatchesOracle({
        tabId: tab0,
        leafId: leaf0A,
        ptyId: 'pty-1',
        incarnationId: 'inc-1'
      })

      // Bind pty-1 to leaf0A via sliced patch
      const local2: WorkspaceSessionState = {
        ...local,
        terminalLayoutsByTabId: {
          ...local.terminalLayoutsByTabId,
          [tab0]: {
            ...local.terminalLayoutsByTabId[tab0]!,
            ptyIdsByLeafId: { [leaf0A]: 'pty-1' }
          }
        },
        terminalPtyIncarnationsByPaneKey: { [`${tab0}:${leaf0A}`]: 'inc-1' }
      }
      noteSlicedSessionPatch(local, local2, ['repo-local::/wt-0'])
      local = local2

      // PTY conflict on another leaf + leaf-in-other-tab conflict + identity index hit
      assertConflictMatchesOracle({
        tabId: tab0,
        leafId: leaf0B,
        ptyId: 'pty-1',
        incarnationId: 'inc-1'
      })
      assertConflictMatchesOracle({
        tabId: tab1,
        leafId: leaf0A,
        ptyId: 'pty-2',
        incarnationId: 'inc-2'
      })
      assertConflictMatchesOracle({
        tabId: tab1,
        leafId: leaf1A,
        ptyId: 'pty-2',
        incarnationId: 'inc-2'
      })
      expect(resolveTerminalSessionWorktreeId(local, 'repo-local::/wt-50')).toBe(
        'repo-local::/wt-50'
      )

      // reusedTerminalIdUnbinding detects stale incarnation and ignores same incarnation
      expect(
        reusedTerminalIdUnbinding(local, {
          ptyId: 'pty-1',
          incarnationId: 'inc-1',
          tabId: tab0,
          leafId: leaf0A
        })
      ).toBeNull()
      const unbound = reusedTerminalIdUnbinding(local, {
        ptyId: 'pty-1',
        incarnationId: 'inc-new',
        tabId: tab1,
        leafId: leaf1A
      })
      expect(unbound).not.toBeNull()
      expect(unbound!.terminalLayoutsByTabId[tab0]!.ptyIdsByLeafId).toEqual({})
      expect(unbound!.terminalPtyIncarnationsByPaneKey).toEqual({})

      // RuntimeOwnedPtyCandidateCache tracks serve/SSH PTY bindings incrementally
      const cache = new RuntimeOwnedPtyCandidateCache()
      const isServeOrSsh = (id: string | null | undefined) =>
        typeof id === 'string' && id.startsWith('ssh:')
      const noExpired = () => new Map<string, ReadonlySet<string | undefined>>()
      expect(cache.hasCandidate(local, isServeOrSsh, noExpired)).toBe(false)

      const localWithSsh: WorkspaceSessionState = {
        ...local,
        terminalLayoutsByTabId: {
          ...local.terminalLayoutsByTabId,
          [tab1]: {
            ...local.terminalLayoutsByTabId[tab1]!,
            ptyIdsByLeafId: { [leaf1A]: 'ssh:host-1:pty-9' }
          }
        }
      }
      noteSlicedSessionPatch(local, localWithSsh, ['repo-local::/wt-1'])
      expect(cache.hasCandidate(localWithSsh, isServeOrSsh, noExpired)).toBe(true)

      const localCleared: WorkspaceSessionState = {
        ...localWithSsh,
        terminalLayoutsByTabId: {
          ...localWithSsh.terminalLayoutsByTabId,
          [tab1]: {
            ...localWithSsh.terminalLayoutsByTabId[tab1]!,
            ptyIdsByLeafId: {}
          }
        }
      }
      noteSlicedSessionPatch(localWithSsh, localCleared, ['repo-local::/wt-1'])
      expect(cache.hasCandidate(localCleared, isServeOrSsh, noExpired)).toBe(false)

      // PartitionRuntimeOwnedPtyCandidateCache matches full scan including expired SSH leases
      const partCache = new PartitionRuntimeOwnedPtyCandidateCache()
      const hasWorktreeCandidate = (
        session: WorkspaceSessionState,
        wtId: string,
        tabs: WorkspaceSessionState['tabsByWorktree'][string],
        expired?: ReadonlyMap<string, ReadonlySet<string | undefined>>
      ) =>
        tabs.some(
          (tab) =>
            isServeOrSsh(tab.ptyId) ||
            Object.values(session.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId ?? {}).some(
              isServeOrSsh
            ) ||
            (expired?.get(wtId)?.has(tab.id) ?? false)
        )
      expect([
        ...partCache.getWorktreeIdsForPartition('local', local, false, hasWorktreeCandidate)
      ]).toEqual([])
      expect([
        ...partCache.getWorktreeIdsForPartition('local', localWithSsh, false, hasWorktreeCandidate)
      ]).toEqual(['repo-local::/wt-1'])
      const expired = new Map<string, ReadonlySet<string | undefined>>([
        ['repo-local::/wt-0', new Set([tab0])]
      ])
      expect(
        new Set(
          partCache.getWorktreeIdsForPartition(
            'local',
            localWithSsh,
            false,
            hasWorktreeCandidate,
            expired
          )
        )
      ).toEqual(new Set(['repo-local::/wt-1', 'repo-local::/wt-0']))
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'depth-1 flat domain chunked hashing and tracked worktree alias caches match full-recompute oracles',
    () => {
      // Depth-1 flat root domain (worktreeMeta-shaped): cached UTF-8 chunks at root must match hashPartsTree
      const parts: { path: string[]; leaf: ReturnType<typeof partsLeaf> }[] = []
      for (let i = 0; i < 600; i++) {
        parts.push({
          path: [`wt-${i}`],
          leaf: partsLeaf(JSON.stringify({ idx: i, hostId: 'local' }))
        })
      }
      const root = partsTreeFromStoredParts(parts)
      const rows = new Map<string, StoredPartRow>()
      let ordinal = 0
      for (const part of partsTreeParts(root)) {
        rows.set(part.key, { ordinal, hash: part.hash })
        ordinal += PROFILE_STATE_PART_ORDINAL_GAP
      }
      let checkpoints = hashPartsTreeIncremental(root, rows).checkpoints
      expect(root.chunkBuffers?.length).toBeGreaterThan(3)
      const untouchedChunk3 = root.chunkBuffers![3]
      const applyDepth1 = (operations: ProfileStateDomainPatchOperation[]) => {
        const [prepared] = prepareProfileStateDomainPatches([
          { domain: 'worktreeMeta', operations }
        ])
        const applied = applyPatchToPartsTree(root, prepared!, 1)
        for (const [key, leaf] of applied.leafDelta!.updated) {
          rows.set(key, { ordinal: rows.get(key)!.ordinal, hash: leaf.hash })
        }
        for (const [key, leaf] of applied.leafDelta!.appended) {
          rows.set(key, { ordinal, hash: leaf.hash })
          ordinal += PROFILE_STATE_PART_ORDINAL_GAP
        }
        for (const key of applied.leafDelta!.removed) {
          rows.delete(key)
        }
        const minOrdinal = computeMinMutatedOrdinal(rows, applied.leafDelta)
        const hashed = hashPartsTreeIncremental(root, rows, checkpoints, minOrdinal)
        expect(hashed.contentHash).toBe(hashPartsTree(root))
        checkpoints = hashed.checkpoints
      }
      applyDepth1([{ kind: 'set', path: ['wt-0'], payload: JSON.stringify({ idx: 999 }) }])
      expect(root.chunkBuffers![3]).toBe(untouchedChunk3)
      applyDepth1([{ kind: 'set', path: ['wt-new'], payload: JSON.stringify({ idx: 600 }) }])
      applyDepth1([{ kind: 'remove', path: ['wt-new'] }])
      expect(root.chunkBuffers![3]).toBe(untouchedChunk3)

      // Tracked worktreeIdentityAliases: O(1) unchanged reuse + invalidation + alias projection oracle
      const worktreeMeta: Record<string, WorktreeMeta> = {}
      const worktreeMetaByIdentity: Record<string, WorktreeMeta> = {}
      const trackedAliases: Record<string, string[]> = {}
      const untrackedAliases: Record<string, string[]> = {}
      const makeMeta = (overrides: Partial<WorktreeMeta>): WorktreeMeta => ({
        displayName: '',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        ...overrides
      })
      for (let i = 0; i < 100; i++) {
        const wtId = `repo::/wt-${i}`
        const meta = makeMeta({
          displayName: `wt-${i}`,
          hostId: 'local',
          instanceId: `inst-${i}`
        })
        const idKey = canonicalWorktreeIdentity({
          worktreeId: wtId,
          executionHostId: 'local',
          instanceId: `inst-${i}`
        })
        worktreeMeta[wtId] = meta
        worktreeMetaByIdentity[idKey] = meta
        trackedAliases[`local|${wtId}`] = [idKey]
        untrackedAliases[`local|${wtId}`] = [idKey]
      }
      worktreeMetaByIdentity['v1|local|extra'] = makeMeta({ displayName: 'extra' })
      trackIndexedWorktreeIdentityAliasesRecord(trackedAliases)
      expect(
        projectWorktreeMetaByIdentityOntoLocators(worktreeMetaByIdentity, {
          worktreeMeta,
          worktreeIdentityAliases: trackedAliases
        })
      ).toEqual(
        projectWorktreeMetaByIdentityOntoLocators(worktreeMetaByIdentity, {
          worktreeMeta,
          worktreeIdentityAliases: untrackedAliases
        })
      )

      const baseline = new WorkspaceSessionSaveBaseline({ reuseUnchangedSubtrees: true })
      const state = {
        worktreeMeta,
        worktreeMetaByIdentity,
        worktreeIdentityAliases: trackedAliases
      }
      const first = captureSelectiveDomainSave({
        baseline,
        domain: 'worktreeIdentityAliases',
        sessionSaves: 'whole',
        state,
        projectDomain: () => trackedAliases
      })
      baseline.acknowledge([first.candidate!])
      const unchanged = captureSelectiveDomainSave({
        baseline,
        domain: 'worktreeIdentityAliases',
        sessionSaves: 'patch',
        state,
        projectDomain: () => trackedAliases
      })
      expect(unchanged.patch?.operations).toEqual([])
      expect(unchanged.candidate?.node).toBe(first.candidate?.node)

      // In-place mutation + invalidation produces exact patch
      trackedAliases['local|repo::/wt-added'] = ['v1|local|added']
      invalidateWorktreeIdentityAliasesIndex(trackedAliases)
      const afterEdit = captureSelectiveDomainSave({
        baseline,
        domain: 'worktreeIdentityAliases',
        sessionSaves: 'patch',
        state,
        projectDomain: () => trackedAliases
      })
      expect(afterEdit.patch?.operations).toEqual([
        {
          kind: 'set',
          path: ['local|repo::/wt-added'],
          payload: JSON.stringify(['v1|local|added'])
        }
      ])
    }
  )
})
