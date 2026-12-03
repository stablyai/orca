// Perf contract: 1.4.283-hourly telemetry showed orca-profile-state-writer doing 378 writes in 22m
// with 75-179 MB worker heap spikes on a 94 MB profile-state.db (46,178 split parts, 29,993 in
// workspaceSession) because (1) automationRuns delta forced split domains to fall back from 'patch'
// to 'whole', (2) whole writes allocated a second 12.8 MB string to check round-trip assembly,
// (3) 1-key patches re-hashed and copied all 29,993 parts, and (4) remote layout frames triggered
// repeated writes even when unchanged or arriving in bursts.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { fixture } from '../../loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { PROFILE_STATE_DOCUMENT_VERSION } from '../database/profile-state-database-schema'
import { hashProfileStatePayload, isRecord } from '../documents/profile-state-document-validation'
import { prepareProfileStateDomainPatches } from '../documents/profile-state-domain-patches'
import { writeProfileStateDomains } from '../documents/profile-state-domain-writes'
import {
  forgetCommittedProfileStateDomains,
  profileStateWriterPatching
} from '../documents/profile-state-patched-domains'
import { readProfileStateSplitDocument } from './profile-state-document-parts-storage'
import { applyPatchToPartsTree } from './profile-state-parts-tree'
import { computeMinMutatedOrdinal, hashPartsTreeIncremental } from './profile-state-parts-tree-hash'
import {
  hashPartsTree,
  readCommittedPartsTree,
  writeCommittedPartsTree
} from './profile-state-parts-tree-storage'
import { recordRemoteLayoutFrame } from '../../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  forgetCommittedProfileStateDomains()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function readTotalChanges(db: ReturnType<typeof openProfileStateDatabase>['db']): number {
  const row: unknown = db.prepare('SELECT total_changes() AS count').get()
  return isRecord(row) && typeof row.count === 'number' ? row.count : -1
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTabsFrame(
  worktree: string,
  tabIds: readonly string[],
  title = 'Shell'
): RuntimeMobileSessionTabsResult {
  return {
    worktree,
    tabs: tabIds.map((id, index) => ({
      type: 'terminal' as const,
      id,
      title,
      customTitle: null,
      color: null,
      parentTabId: id,
      leafId: `leaf-${id}`,
      isActive: index === 0,
      status: 'ready' as const,
      terminal: `pty-${id}`
    })),
    activeTabId: tabIds[0] ?? null,
    publicationEpoch: '1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabType: tabIds.length > 0 ? 'terminal' : null
  }
}

describe('profile-state-writer incremental performance contract', () => {
  it('patches workspaceSession instead of falling back to whole when automationRuns delta is dirty', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const appDir = makeTempDir('orca-perf-auto-patch-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()

    // Warm the baseline with one workspaceSession edit + flush.
    const initialSession = store.getWorkspaceSession()
    store.setWorkspaceSession({ ...initialSession, activeTabId: 'tab-warm' })
    await store.flushPendingOrThrowAsync()

    authority.captures.length = 0
    authority.patchCaptures.length = 0

    // Mutate 1 key in workspaceSession AND record an automation run in the same write batch.
    const nextSession = { ...store.getWorkspaceSession(), activeTabId: 'tab-patched-with-auto' }
    store.setWorkspaceSession(nextSession)
    const [automation] = store.listAutomations()
    expect(automation).toBeDefined()
    const createdRun = store.createAutomationRun(automation!, 1_700_000_000_123, 'scheduled')
    await store.flushPendingOrThrowAsync()

    const wholeDomains = authority.captures.flat().map(({ domain }) => domain)
    const patchedOps = authority.patchCaptures
      .flat()
      .flatMap(({ domain, operations }) =>
        operations.map((op) => `${domain} ${op.kind} ${op.path.join('/')}`)
      )

    expect(wholeDomains).not.toContain('workspaceSession')
    expect(patchedOps).toEqual(['workspaceSession set activeTabId'])

    const persisted = readState()
    expect(persisted.workspaceSession.activeTabId).toBe('tab-patched-with-auto')
    expect(persisted.automationRuns.some((run: { id: string }) => run.id === createdRun.id)).toBe(
      true
    )
  })

  it('hashes and updates O(1) parts on a 1-key patch in a 2,000-part split domain with exact hash parity', () => {
    const dir = makeTempDir('orca-perf-2000-parts-')
    const { db } = openProfileStateDatabase(join(dir, 'profile-state.db'), 'perf-2000')
    try {
      const partCount = 2_000
      const domainData: Record<
        string,
        { displayName: string; comment: string; sortOrder: number }
      > = {}
      for (let i = 0; i < partCount; i++) {
        const key = `repo::/wt/${String(i).padStart(4, '0')}`
        domainData[key] = { displayName: `WT ${i}`, comment: `note-${i}`, sortOrder: i }
      }
      const initialPayload = JSON.stringify(domainData)
      const initialWrite = writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'worktreeMeta', payload: initialPayload }],
        patching: profileStateWriterPatching
      })
      expect(initialWrite.revision).toBe(1)

      // Load committed tree and seed checkpoints via one initial incremental hash pass.
      const loaded = readCommittedPartsTree(db, 'worktreeMeta', {
        contentHash: hashProfileStatePayload(initialPayload),
        revision: 1,
        legacyRevision: 1
      })
      const seeded = hashPartsTreeIncremental(loaded.root, loaded.rows)
      expect(seeded.contentHash).toBe(hashPartsTree(loaded.root))
      loaded.hashCheckpoints = seeded.checkpoints

      // Patch the last key (index 1,999 of 2,000): verify O(1) hashed leaves and O(1) SQLite writes.
      const targetKey = 'repo::/wt/1999'
      const updatedValue = { displayName: 'WT 1999', comment: 'edited-once', sortOrder: 1999 }
      const [preparedPatch] = prepareProfileStateDomainPatches([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: [targetKey], payload: JSON.stringify(updatedValue) }]
        }
      ])

      const applied = applyPatchToPartsTree(loaded.root, preparedPatch!, 1)
      expect(applied.changed).toBe(true)
      expect(applied.leafDelta?.updated.size).toBe(1)
      expect(applied.leafDelta?.appended.size).toBe(0)
      expect(applied.leafDelta?.removed.size).toBe(0)

      const minOrdinal = computeMinMutatedOrdinal(loaded.rows, applied.leafDelta)
      const incrementalHash = hashPartsTreeIncremental(
        loaded.root,
        loaded.rows,
        loaded.hashCheckpoints,
        minOrdinal
      )
      // Hardcoded O(1) bound: stride is 64 on 2,000 parts, so <= 64 leaves hashed (not 2,000).
      expect(incrementalHash.hashedLeaves).toBeLessThanOrEqual(64)
      expect(incrementalHash.contentHash).toBe(hashPartsTree(loaded.root))

      const changesBefore = readTotalChanges(db)
      const committed = writeCommittedPartsTree(
        db,
        'worktreeMeta',
        loaded,
        loaded.root,
        {
          domainVersion: PROFILE_STATE_DOCUMENT_VERSION,
          revision: 2,
          updatedAt: 1_700_000_000_000,
          contentHash: incrementalHash.contentHash,
          legacyRevision: 1
        },
        applied.leafDelta,
        incrementalHash.checkpoints
      )
      const changesAfter = readTotalChanges(db)
      // Exactly 2 SQLite row writes: 1 part row UPDATE + 1 parts_meta UPSERT (not 2,000).
      expect(changesAfter - changesBefore).toBe(2)

      // Re-read from SQLite and assert byte-identical JSON and SHA-256 checksum.
      const expectedData = { ...domainData, [targetKey]: updatedValue }
      const expectedJson = JSON.stringify(expectedData)
      const reassembled = readProfileStateSplitDocument(db, 'worktreeMeta', 1)
      expect(reassembled?.payload).toBe(expectedJson)
      expect(reassembled?.contentHash).toBe(hashProfileStatePayload(expectedJson))
      expect(committed.contentHash).toBe(hashProfileStatePayload(expectedJson))
    } finally {
      db.close()
    }
  })

  it('skips content-equal remote layout frames, coalesces bursts, and preserves the final frame on flush', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const appDir = makeTempDir('orca-perf-remote-layout-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()

    authority.captures.length = 0
    authority.patchCaptures.length = 0

    const census = (tabIds: readonly string[], title = 'Shell') => ({
      ok: true as const,
      id: 'req-1',
      result: { type: 'snapshots', snapshots: [makeTabsFrame('/remote/wt', tabIds, title)] },
      _meta: { runtimeId: 'rt-1' }
    })
    const updated = (tabIds: readonly string[], title = 'Shell') => ({
      ok: true as const,
      id: 'req-2',
      result: { type: 'updated', ...makeTabsFrame('/remote/wt', tabIds, title) },
      _meta: { runtimeId: 'rt-1' }
    })

    // Initial census + flush establishes baseline.
    recordRemoteLayoutFrame(store, 'env-1', 'session.tabs.subscribeAll', census(['t1']))
    await store.flushPendingOrThrowAsync()
    authority.captures.length = 0

    // 20 identical census/update frames must schedule 0 writes.
    for (let i = 0; i < 10; i++) {
      recordRemoteLayoutFrame(store, 'env-1', 'session.tabs.subscribeAll', census(['t1']))
      recordRemoteLayoutFrame(store, 'env-1', 'session.tabs.subscribeAll', updated(['t1']))
    }
    await vi.advanceTimersByTimeAsync(20_000)
    expect(authority.captures).toHaveLength(0)

    // 10 rapid structural frames within the coalesce window coalesce into 1 scheduled write.
    for (let i = 1; i <= 10; i++) {
      recordRemoteLayoutFrame(
        store,
        'env-1',
        'session.tabs.subscribeAll',
        updated(['t1', `t-${i}`])
      )
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(authority.captures).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10_000)
    await store.waitForPendingWrite()
    expect(authority.captures).toHaveLength(1)
    expect(readState().remoteLayoutSnapshots['env-1'].workspaces['/remote/wt'].tabs).toHaveLength(2)

    // Explicit flush before the coalesce timer fires persists the final frame without loss,
    // and the later timer tick becomes a no-op.
    authority.captures.length = 0
    recordRemoteLayoutFrame(
      store,
      'env-1',
      'session.tabs.subscribeAll',
      updated(['t1', 't-final-1', 't-final-2'])
    )
    await store.flushPendingOrThrowAsync()
    expect(authority.captures).toHaveLength(1)
    expect(
      readState().remoteLayoutSnapshots['env-1'].workspaces['/remote/wt'].tabs.map(
        (t: { id: string }) => t.id
      )
    ).toEqual(['t1', 't-final-1', 't-final-2'])

    authority.captures.length = 0
    await vi.advanceTimersByTimeAsync(20_000)
    expect(authority.captures).toHaveLength(0)

    // A structural layout frame arriving while a write is in flight during flushPendingOrThrowAsync
    // must advance writeGeneration so the flush does not resolve before persisting the new frame.
    const gate = authority.pause()
    store.setWorkspaceSession({ ...store.getWorkspaceSession(), activeTabId: 'tab-during-flush' })
    const flushPromise = store.flushPendingOrThrowAsync()
    await gate.started.promise
    recordRemoteLayoutFrame(
      store,
      'env-1',
      'session.tabs.subscribeAll',
      updated(['t1', 't-in-flight'])
    )
    gate.finish.resolve()
    await flushPromise
    expect(
      readState().remoteLayoutSnapshots['env-1'].workspaces['/remote/wt'].tabs.map(
        (t: { id: string }) => t.id
      )
    ).toEqual(['t1', 't-in-flight'])
  })
})
