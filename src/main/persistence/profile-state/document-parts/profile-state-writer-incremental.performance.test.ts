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
import {
  PROFILE_STATE_DOCUMENT_PARTS_META_TABLE,
  PROFILE_STATE_DOCUMENT_PARTS_TABLE,
  PROFILE_STATE_DOCUMENT_VERSION
} from '../database/profile-state-database-schema'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hashProfileStatePayload } from '../documents/profile-state-document-validation'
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
import { ipcMain } from 'electron'
import { registerSessionReadAndFlushHandlers } from '../../../ipc/session-write-trace'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { persistBotStore } from '../../../bots/bot-controller-store'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const handlers = vi.hoisted(() => new Map<string, () => Promise<void>>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: () => Promise<void>) => handlers.set(channel, handler)
  }
}))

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
  return isPlainRecord(row) && typeof row.count === 'number' ? row.count : -1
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

  it('patches remoteLayoutSnapshots as keyed depth-3 entries instead of rewriting the whole domain', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const appDir = makeTempDir('orca-perf-remote-layout-patch-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()

    const census = {
      ok: true as const,
      id: 'req-census',
      result: {
        type: 'snapshots' as const,
        snapshots: [
          makeTabsFrame('/remote/wt-a', ['t-a1']),
          makeTabsFrame('/remote/wt-b', ['t-b1']),
          makeTabsFrame('/remote/wt-c', ['t-c1'])
        ]
      },
      _meta: { runtimeId: 'rt-1' }
    }
    recordRemoteLayoutFrame(store, 'env-1', 'session.tabs.subscribeAll', census)
    await store.flushPendingOrThrowAsync()

    authority.captures.length = 0
    authority.patchCaptures.length = 0

    // Title-only update marks remoteLayoutSnapshots dirty ('later') and piggybacks on the next save.
    recordRemoteLayoutFrame(store, 'env-1', 'session.tabs.subscribeAll', {
      ok: true as const,
      id: 'req-title',
      result: { type: 'updated' as const, ...makeTabsFrame('/remote/wt-b', ['t-b1'], 'Running…') },
      _meta: { runtimeId: 'rt-1' }
    })
    const [automation] = store.listAutomations()
    expect(automation).toBeDefined()
    store.createAutomationRun(automation!, 1_700_000_001_000, 'scheduled')
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })

    const wholeDomains = authority.captures.flat().map(({ domain }) => domain)
    const patchedOps = authority.patchCaptures
      .flat()
      .flatMap(({ domain, operations }) =>
        operations.map((op) => `${domain} ${op.kind} ${op.path.join('/')}`)
      )
    expect(wholeDomains).not.toContain('remoteLayoutSnapshots')
    expect(wholeDomains).not.toContain('automations')
    expect(patchedOps).toEqual(['remoteLayoutSnapshots set env-1/workspaces//remote/wt-b'])
    expect(
      readState().remoteLayoutSnapshots['env-1'].workspaces['/remote/wt-b'].tabs[0].title
    ).toBe('Running…')
    expect(
      readState().remoteLayoutSnapshots['env-1'].workspaces['/remote/wt-a'].tabs[0].title
    ).toBe('Shell')
  })

  it('keeps sustained depth-2 nested appends O(1) without global ordinal renumbering on legacy 1024-gap databases', () => {
    const dir = makeTempDir('orca-perf-nested-appends-')
    const { db } = openProfileStateDatabase(join(dir, 'profile-state.db'), 'perf-nested-2000')
    try {
      const session: {
        tabsByWorktree: Record<string, { id: string }[]>
        terminalLayoutsByTabId: Record<string, { activeLeafId: string }>
        activeTabId: string
      } = {
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        activeTabId: 't-0'
      }
      for (let i = 0; i < 1_000; i++) {
        const suffix = String(i).padStart(4, '0')
        session.tabsByWorktree[`wt-${suffix}`] = [{ id: `t-${suffix}` }]
        session.terminalLayoutsByTabId[`t-${suffix}`] = { activeLeafId: `leaf-${suffix}` }
      }
      let rev = writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(session) }],
        patching: profileStateWriterPatching
      }).revision

      // Simulate an existing live profile whose parts were laid out with legacy 1024-gap ordinals.
      forgetCommittedProfileStateDomains()
      const existingRows = db
        .prepare(
          `SELECT part_key FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE}
           WHERE domain = ? ORDER BY ordinal`
        )
        .all('workspaceSession')
      const setLegacyOrdinal = db.prepare(
        `UPDATE ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} SET ordinal = ?
         WHERE domain = ? AND part_key = ?`
      )
      db.exec('BEGIN')
      try {
        existingRows.forEach((row, idx) => {
          if (isPlainRecord(row) && typeof row.part_key === 'string') {
            setLegacyOrdinal.run(idx * 1024, 'workspaceSession', row.part_key)
          }
        })
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }

      // Warm cache with one update, then perform 25 consecutive appends into the non-last nested map.
      // With legacy bisection + global fallback, insertion #11 renumbered all 2,001 rows.
      session.tabsByWorktree['wt-0999'] = [{ id: 't-0999-warm' }]
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [
              {
                kind: 'set',
                path: ['tabsByWorktree', 'wt-0999'],
                payload: '[{"id":"t-0999-warm"}]'
              }
            ]
          }
        ],
        patching: profileStateWriterPatching
      }).revision

      const changesBefore = readTotalChanges(db)
      let maxSingleWriteChanges = 0
      for (let i = 0; i < 25; i++) {
        const key = `wt-burst-${String(i).padStart(2, '0')}`
        const value = [{ id: `t-burst-${i}` }]
        session.tabsByWorktree[key] = value
        const stepBefore = readTotalChanges(db)
        rev = writeProfileStateDomains(db, {
          expectedRevision: rev,
          replacements: [],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                { kind: 'set', path: ['tabsByWorktree', key], payload: JSON.stringify(value) }
              ]
            }
          ],
          patching: profileStateWriterPatching
        }).revision
        const stepChanges = readTotalChanges(db) - stepBefore
        maxSingleWriteChanges = Math.max(maxSingleWriteChanges, stepChanges)
      }
      const totalChanges = readTotalChanges(db) - changesBefore
      // Normal nested append = 3 SQLite row writes (part INSERT + parts_meta + revision);
      // local window rebalance touches O(window) rows, never all 2,000+ rows.
      expect(maxSingleWriteChanges).toBeLessThan(64)
      expect(totalChanges).toBeLessThan(200)

      const expectedJson = JSON.stringify(session)
      const reassembled = readProfileStateSplitDocument(db, 'workspaceSession', 1)
      expect(reassembled?.payload).toBe(expectedJson)
      expect(reassembled?.contentHash).toBe(hashProfileStatePayload(expectedJson))
    } finally {
      db.close()
    }
  })

  it('keeps persistPtyBinding on fast_lane when unrelated domains are dirty, and flushes only when its own session domain is dirty', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const appDir = makeTempDir('orca-perf-pty-binding-fast-lane-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()

    const localBinding = {
      worktreeId: 'repo-1::/tmp/wt-1',
      tabId: 'tab-local-1',
      leafId: '11111111-1111-4111-8111-111111111111',
      ptyId: 'pty-local-1',
      incarnationId: 'inc-local-1',
      mayCreate: true,
      origin: 'spawn' as const
    }
    const sshHostId = toSshExecutionHostId('conn-1')
    const sshBinding = {
      worktreeId: 'repo-ssh::/home/dev/wt-1',
      tabId: 'tab-ssh-1',
      leafId: '22222222-2222-4222-8222-222222222222',
      ptyId: 'pty-ssh-1',
      incarnationId: 'inc-ssh-1',
      mayCreate: true,
      origin: 'spawn' as const
    }

    expect(await store.persistPtyBinding(localBinding)).toBe(true)
    expect(await store.persistPtyBinding(sshBinding, sshHostId)).toBe(true)

    authority.captures.length = 0
    authority.patchCaptures.length = 0

    // Dirty multiple unrelated domains (worktreeMeta, remoteLayoutSnapshots, and remote session partition),
    // bumping global writeGeneration well ahead of lastDurableWriteGeneration with pending timers.
    store.setWorktreeMeta(hostWorktreeTarget({ id: 'repo-1::/tmp/wt-1', hostId: 'local' }), {
      comment: 'unrelated-meta-edit'
    })
    recordRemoteLayoutFrame(store, 'env-1', 'session.tabs.subscribeAll', {
      ok: true as const,
      id: 'req-1',
      result: { type: 'updated' as const, ...makeTabsFrame('/remote/wt', ['t1', 't2']) },
      _meta: { runtimeId: 'rt-1' }
    })
    store.setWorkspaceSession(
      { ...store.getWorkspaceSession(sshHostId), activeTabId: 'tab-ssh-other' },
      sshHostId
    )

    // Reattaching the already-durable local binding must stay on fast_lane (0 disk writes).
    expect(
      await store.persistPtyBinding({ ...localBinding, mayCreate: false, origin: 'reattach' })
    ).toBe(true)
    expect(authority.captures).toHaveLength(0)

    // Reattaching the SSH binding while its own partition (workspaceSessionsByHostId) IS dirty must flush.
    expect(
      await store.persistPtyBinding(
        { ...sshBinding, mayCreate: false, origin: 'reattach' },
        sshHostId
      )
    ).toBe(true)
    expect(authority.captures).toHaveLength(1)

    // After that flush, dirty ONLY local workspaceSession: local reattach must flush, SSH reattach must not.
    authority.captures.length = 0
    store.setWorkspaceSession({ ...store.getWorkspaceSession(), activeTabId: 'tab-local-edited' })
    expect(
      await store.persistPtyBinding(
        { ...sshBinding, mayCreate: false, origin: 'reattach' },
        sshHostId
      )
    ).toBe(true)
    expect(authority.captures).toHaveLength(0)

    expect(
      await store.persistPtyBinding({ ...localBinding, mayCreate: false, origin: 'reattach' })
    ).toBe(true)
    expect(authority.captures).toHaveLength(1)
    expect(readState().workspaceSession.activeTabId).toBe('tab-local-edited')
  })

  // PR #69511: an untracked session or bot barrier woke the writer and widened queued writes.
  it('skips worker writes on clean trackedOnly flushes and preserves selective workspaceSession patches when coalesced', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const appDir = makeTempDir('orca-perf-tracked-only-flush-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only session:flush runs, and it reads only the Store.
    registerSessionReadAndFlushHandlers(store, {} as OrcaRuntimeService, () => {}, ipcMain)
    const flushSession = handlers.get('session:flush')!
    const visits = Object.fromEntries(
      Array.from({ length: 1_900 }, (_, i) => [`repo::/wt/${i}`, i + 1])
    )
    store.setWorkspaceSession({
      ...store.getWorkspaceSession(),
      activeTabId: 'tab-warm',
      lastVisitedAtByWorktreeId: visits
    })
    await store.flushPendingOrThrowAsync({ trackedOnly: true })

    authority.captures.length = 0
    authority.patchCaptures.length = 0
    const revisionChecks = vi.spyOn(authority, 'assertCurrentRevision')

    // Clean trackedOnly flushes (and callers like persistBotStore) perform zero worker writes and zero revision-fence wakeups.
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
    await persistBotStore(store)
    await flushSession()
    expect(authority.captures).toHaveLength(0)
    expect(authority.patchCaptures).toHaveLength(0)
    expect(revisionChecks).not.toHaveBeenCalled()

    // Coalescing a trackedOnly flush onto a queued selective write preserves split-domain patching.
    const gate = authority.pause()
    store.setWorkspaceSession({ ...store.getWorkspaceSession(), activeTabId: 'tab-in-flight' })
    const firstFlush = store.flushPendingOrThrowAsync({ trackedOnly: true })
    await gate.started.promise

    const target = 'repo::/wt/1899'
    store.setWorkspaceSession({
      ...store.getWorkspaceSession(),
      lastVisitedAtByWorktreeId: { ...visits, [target]: 9_999 }
    })
    const queuedSelective = flushSession()
    const coalescedTracked = persistBotStore(store)
    gate.finish.resolve()
    await Promise.all([firstFlush, queuedSelective, coalescedTracked])
    await flushSession()
    expect(authority.captures).toHaveLength(2)
    expect(revisionChecks).not.toHaveBeenCalled()

    const wholeDomains = authority.captures.flat().map(({ domain }) => domain)
    const patchedOps = authority.patchCaptures
      .flat()
      .flatMap(({ domain, operations }) =>
        operations.map((op) => `${domain} ${op.kind} ${op.path.join('/')}`)
      )
    expect(wholeDomains).not.toContain('workspaceSession')
    expect(patchedOps).toEqual([
      'workspaceSession set activeTabId',
      'workspaceSession set lastVisitedAtByWorktreeId/repo::/wt/1899'
    ])
    expect(readState().workspaceSession.lastVisitedAtByWorktreeId[target]).toBe(9_999)
  })

  // PRs #44784 and #61132: existing SQLite part updates and legacy mirror removal, independent of #69511's Store barrier.
  it('keeps warm visit-only workspaceSession updates single-part and identical replays zero-write with zero legacy payload rewrites', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const dir = makeTempDir('orca-perf-warm-visit-')
    const { db } = openProfileStateDatabase(join(dir, 'profile-state.db'), 'perf-warm-visit')
    try {
      const lastVisitedAtByWorktreeId: Record<string, number> = {}
      const tabsByWorktree: Record<string, { id: string }[]> = {}
      for (let i = 0; i < 1_900; i++) {
        const key = `repo::/wt/${String(i).padStart(4, '0')}`
        lastVisitedAtByWorktreeId[key] = 1_700_000_000_000 + i
        tabsByWorktree[key] = [{ id: `tab-${i}` }]
      }
      const session = { lastVisitedAtByWorktreeId, tabsByWorktree, activeTabId: 'tab-0' }
      let rev = writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(session) }],
        patching: profileStateWriterPatching
      }).revision

      const readLegacyRow = () =>
        db
          .prepare(
            'SELECT revision, updated_at, content_hash FROM profile_state_documents WHERE domain = ?'
          )
          .get('workspaceSession')
      const readPartsRevision = () => {
        const row: unknown = db
          .prepare(
            `SELECT revision FROM ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE} WHERE domain = ?`
          )
          .get('workspaceSession')
        return isPlainRecord(row) && typeof row.revision === 'number' ? row.revision : -1
      }
      const legacyBefore = readLegacyRow()

      // Warm visit-only edit on 1 existing workspace touches 1 part + parts_meta + meta revision (3 rows), never legacy.
      const targetKey = 'repo::/wt/1899'
      const nextVisit = 1_700_000_999_000
      session.lastVisitedAtByWorktreeId[targetKey] = nextVisit
      const changesBeforeVisit = readTotalChanges(db)
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [
              {
                kind: 'set',
                path: ['lastVisitedAtByWorktreeId', targetKey],
                payload: JSON.stringify(nextVisit)
              }
            ]
          }
        ],
        patching: profileStateWriterPatching
      }).revision
      expect(readTotalChanges(db) - changesBeforeVisit).toBe(3)
      expect(readLegacyRow()).toEqual(legacyBefore)

      // Identical replay changes 0 SQLite rows and 0 session parts revision.
      const partsRevBeforeReplay = readPartsRevision()
      const changesBeforeReplay = readTotalChanges(db)
      const replay = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [
              {
                kind: 'set',
                path: ['lastVisitedAtByWorktreeId', targetKey],
                payload: JSON.stringify(nextVisit)
              }
            ]
          }
        ],
        patching: profileStateWriterPatching
      })
      expect(replay.revision).toBe(rev)
      expect(readPartsRevision()).toBe(partsRevBeforeReplay)
      expect(readTotalChanges(db) - changesBeforeReplay).toBe(0)
      expect(readLegacyRow()).toEqual(legacyBefore)

      const expectedJson = JSON.stringify(session)
      const reassembled = readProfileStateSplitDocument(db, 'workspaceSession', 1)
      expect(reassembled?.payload).toBe(expectedJson)
      expect(reassembled?.contentHash).toBe(hashProfileStatePayload(expectedJson))
    } finally {
      db.close()
    }
  })
})
