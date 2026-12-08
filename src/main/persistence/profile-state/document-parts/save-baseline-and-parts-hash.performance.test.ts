// Perf contract + full-recompute oracle for cached UTF-8 parts-tree chunk hashing,
// tracked worktree alias projection, identity/candidate caches, and scoped reboundLeafIds.

import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-patch-lineage'
import {
  invalidateWorktreeIdentityAliasesIndex,
  trackIndexedWorktreeIdentityAliasesRecord
} from '../../loading-store/worktree-metadata/worktree-meta-structure-index'
import { projectWorktreeMetaByIdentityOntoLocators } from '../../loading-store/worktree-metadata/worktree-meta-alias-projection'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { reboundLeafIds } from '../../terminal-topology/pane-ownership/layout-command-binding-generations'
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

function makeLargeSession(worktreeCount: number, repoId: string): WorkspaceSessionState {
  const session = getDefaultWorkspaceSession()
  session.activeTabIdByWorktree = {}
  session.terminalLayoutsByTabId = {}
  session.terminalPtyIncarnationsByPaneKey = {}
  for (let i = 0; i < worktreeCount; i++) {
    const wt = `${repoId}::/wt-${i}`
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

function makeMeta(overrides: Partial<WorktreeMeta>): WorktreeMeta {
  return {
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
  }
}

describe('parts-tree chunk hash cache and incremental binding/projection caches', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'perf contract + oracle: depth-2 UTF-8 chunk cache reuses untouched chunks and matches hashPartsTree across updates, appends, and removals',
    () => {
      const { root, rows, maxOrdinal: initialMax } = buildPartsTree(4000)
      let maxOrdinal = initialMax
      const initial = hashPartsTreeIncremental(root, rows)
      expect(initial.contentHash).toBe(hashPartsTree(root))
      expect(initial.builtChunkBuffers).toBeGreaterThan(150)
      let checkpoints = initial.checkpoints

      const applyAndVerify = (operations: ProfileStateDomainPatchOperation[]) => {
        const [prepared] = prepareProfileStateDomainPatches([
          { domain: 'workspaceSession', operations }
        ])
        const applied = applyPatchToPartsTree(root, prepared!, 2)
        expect(applied.changed).toBe(true)
        const minOrdinal = computeMinMutatedOrdinal(rows, applied.leafDelta)
        if (applied.leafDelta) {
          for (const [key, leaf] of applied.leafDelta.updated) {
            rows.set(key, { ordinal: rows.get(key)!.ordinal, hash: leaf.hash })
          }
          const plan = planNestedAppendOrdinals(rows, applied.leafDelta.nestedAppends, maxOrdinal)
          expect(plan).toBeDefined()
          maxOrdinal = plan!.maxOrdinal
          for (let i = 0; i < applied.leafDelta.nestedAppends.length; i++) {
            const entry = applied.leafDelta.nestedAppends[i]!
            rows.set(entry.key, { ordinal: plan!.ordinals[i]!, hash: entry.leaf.hash })
          }
          for (const key of applied.leafDelta.removed) {
            rows.delete(key)
          }
        }
        const hashed = hashPartsTreeIncremental(root, rows, checkpoints, minOrdinal)
        expect(hashed.contentHash).toBe(hashPartsTree(root))
        checkpoints = hashed.checkpoints
        return hashed
      }

      // In-place update at key-0 rebuilds only its single 64-key chunk and reuses the rest.
      const afterUpdate = applyAndVerify([
        {
          kind: 'set',
          path: ['terminalLayoutsByTabId', 'key-0'],
          payload: JSON.stringify({ id: 'key-0', n: 999, payload: 'y'.repeat(80) })
        }
      ])
      expect(afterUpdate.builtChunkBuffers).toBe(1)
      expect(afterUpdate.reusedChunkBuffers).toBeGreaterThan(100)

      // Repeated root scalar updates + tail appends reuse every untouched chunk across all 12,000 leaves.
      for (let i = 0; i < 6; i++) {
        const hashed = applyAndVerify([
          { kind: 'set', path: ['activeWorktreeId'], payload: JSON.stringify(`wt-${i + 1}`) },
          {
            kind: 'set',
            path: ['terminalLayoutsByTabId', `new-key-${i}`],
            payload: JSON.stringify({ id: `new-key-${i}`, n: i })
          }
        ])
        expect(hashed.builtChunkBuffers).toBe(1)
        expect(hashed.reusedChunkBuffers).toBeGreaterThan(150)
      }

      // Tail removal invalidates at most one chunk; interior removal matches full oracle hash.
      const afterTailRemove = applyAndVerify([
        { kind: 'remove', path: ['terminalLayoutsByTabId', 'new-key-5'] }
      ])
      expect(afterTailRemove.builtChunkBuffers).toBeLessThanOrEqual(1)

      const afterInteriorRemove = applyAndVerify([
        { kind: 'remove', path: ['terminalLayoutsByTabId', 'key-10'] }
      ])
      expect(afterInteriorRemove.contentHash).toBe(hashPartsTree(root))
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'perf contract + oracle: depth-1 flat domain chunked hashing and tracked worktree alias projection match full-recompute oracles',
    () => {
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
      const initial = hashPartsTreeIncremental(root, rows)
      expect(initial.contentHash).toBe(hashPartsTree(root))
      expect(initial.builtChunkBuffers).toBeGreaterThan(5)
      let checkpoints = initial.checkpoints

      const applyDepth1 = (operations: ProfileStateDomainPatchOperation[]) => {
        const [prepared] = prepareProfileStateDomainPatches([
          { domain: 'worktreeMeta', operations }
        ])
        const applied = applyPatchToPartsTree(root, prepared!, 1)
        const minOrdinal = computeMinMutatedOrdinal(rows, applied.leafDelta)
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
        const hashed = hashPartsTreeIncremental(root, rows, checkpoints, minOrdinal)
        expect(hashed.contentHash).toBe(hashPartsTree(root))
        checkpoints = hashed.checkpoints
        return hashed
      }

      const afterUpdate = applyDepth1([
        { kind: 'set', path: ['wt-0'], payload: JSON.stringify({ idx: 999 }) }
      ])
      expect(afterUpdate.builtChunkBuffers).toBe(1)
      expect(afterUpdate.reusedChunkBuffers).toBeGreaterThan(5)

      const afterAppend = applyDepth1([
        { kind: 'set', path: ['wt-new'], payload: JSON.stringify({ idx: 600 }) }
      ])
      expect(afterAppend.builtChunkBuffers).toBeLessThanOrEqual(1)

      const afterRemove = applyDepth1([{ kind: 'remove', path: ['wt-new'] }])
      expect(afterRemove.builtChunkBuffers).toBeLessThanOrEqual(1)

      // Tracked worktreeIdentityAliases projection matches untracked oracle before and after invalidation.
      const worktreeMeta: Record<string, WorktreeMeta> = {}
      const worktreeMetaByIdentity: Record<string, WorktreeMeta> = {}
      const trackedAliases: Record<string, string[]> = {}
      const untrackedAliases: Record<string, string[]> = {}
      for (let i = 0; i < 100; i++) {
        const wtId = `repo::/wt-${i}`
        const meta = makeMeta({ displayName: `wt-${i}`, hostId: 'local', instanceId: `inst-${i}` })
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

      const addedWt = 'repo::/wt-added'
      const addedMeta = makeMeta({ displayName: 'added', hostId: 'local', instanceId: 'inst-add' })
      const addedKey = canonicalWorktreeIdentity({
        worktreeId: addedWt,
        executionHostId: 'local',
        instanceId: 'inst-add'
      })
      worktreeMeta[addedWt] = addedMeta
      worktreeMetaByIdentity[addedKey] = addedMeta
      trackedAliases[`local|${addedWt}`] = [addedKey]
      untrackedAliases[`local|${addedWt}`] = [addedKey]
      invalidateWorktreeIdentityAliasesIndex(trackedAliases)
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
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'oracle: identity index, runtime-owned PTY candidate caches (including unlined reload), and scoped reboundLeafIds match full scans',
    () => {
      const local = makeLargeSession(400, 'repo-local')
      const tab0 = uuid(1000)
      const tab1 = uuid(1001)
      const leaf0A = uuid(100_000)
      const leaf1A = uuid(100_002)

      expect(resolveTerminalSessionWorktreeId(local, 'repo-local::/wt-50')).toBe(
        'repo-local::/wt-50'
      )

      // Scoped reboundLeafIds with patch lineage matches unlined full scan.
      const bound: WorkspaceSessionState = {
        ...local,
        terminalLayoutsByTabId: {
          ...local.terminalLayoutsByTabId,
          [tab0]: {
            ...local.terminalLayoutsByTabId[tab0]!,
            ptyIdsByLeafId: { [leaf0A]: 'pty-1' }
          }
        }
      }
      const boundUnlined = structuredClone(bound)
      noteSlicedSessionPatch(local, bound, ['repo-local::/wt-0'])
      expect(reboundLeafIds(local, bound)).toEqual(reboundLeafIds(local, boundUnlined))
      expect(reboundLeafIds(local, bound)).toEqual([leaf0A])

      // RuntimeOwnedPtyCandidateCache & PartitionRuntimeOwnedPtyCandidateCache track edits and unlined reloads.
      const cache = new RuntimeOwnedPtyCandidateCache()
      const isServeOrSsh = (id: string | null | undefined) =>
        typeof id === 'string' && id.startsWith('ssh:')
      const noExpired = () => new Map<string, ReadonlySet<string | undefined>>()
      expect(cache.hasCandidate(local, isServeOrSsh, noExpired)).toBe(false)

      const withSsh: WorkspaceSessionState = {
        ...local,
        terminalLayoutsByTabId: {
          ...local.terminalLayoutsByTabId,
          [tab1]: {
            ...local.terminalLayoutsByTabId[tab1]!,
            ptyIdsByLeafId: { [leaf1A]: 'ssh:host-1:pty-9' }
          }
        }
      }
      noteSlicedSessionPatch(local, withSsh, ['repo-local::/wt-1'])
      expect(cache.hasCandidate(withSsh, isServeOrSsh, noExpired)).toBe(true)

      // Unlined partition reload (e.g. host reconnect without lineage) falls back to exact scan.
      const reloadedCleared = structuredClone(local)
      expect(cache.hasCandidate(reloadedCleared, isServeOrSsh, noExpired)).toBe(false)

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
        ...partCache.getWorktreeIdsForPartition('local', withSsh, false, hasWorktreeCandidate)
      ]).toEqual(['repo-local::/wt-1'])
      const expired = new Map<string, ReadonlySet<string | undefined>>([
        ['repo-local::/wt-0', new Set([tab0])]
      ])
      expect(
        new Set(
          partCache.getWorktreeIdsForPartition(
            'local',
            withSsh,
            false,
            hasWorktreeCandidate,
            expired
          )
        )
      ).toEqual(new Set(['repo-local::/wt-1', 'repo-local::/wt-0']))
      expect([
        ...partCache.getWorktreeIdsForPartition(
          'local',
          reloadedCleared,
          false,
          hasWorktreeCandidate
        )
      ]).toEqual([])
    }
  )
})
