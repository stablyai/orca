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
  PROFILE_STATE_DOCUMENT_PARTS_TABLE,
  PROFILE_STATE_DOCUMENT_VERSION
} from '../database/profile-state-database-schema'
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
import { readCommittedPartsTree, writeCommittedPartsTree } from './profile-state-parts-tree-storage'
import { hashPartsTreeUncached } from './profile-state-parts-tree-uncached.test-fixture'
import { isPlainRecord } from '#shared/validation/plain-record'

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

describe('profile-state-writer incremental performance contract', () => {
  it('patches workspaceSession instead of falling back to whole when automationRuns delta is dirty', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const appDir = makeTempDir('orca-perf-auto-patch-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()

    // Warm the baseline with one workspaceSession edit + flush.
    const initialSession = store.getWorkspaceSession()
    store.parts.sessionSnapshots.setWorkspaceSession({ ...initialSession, activeTabId: 'tab-warm' })
    await store.flushPendingOrThrowAsync()

    authority.captures.length = 0
    authority.patchCaptures.length = 0

    // Mutate 1 key in workspaceSession AND record an automation run in the same write batch.
    const nextSession = { ...store.getWorkspaceSession(), activeTabId: 'tab-patched-with-auto' }
    store.parts.sessionSnapshots.setWorkspaceSession(nextSession)
    const [automation] = store.listAutomations()
    expect(automation).toBeDefined()
    const createdRun = store.parts.automations.createAutomationRun(
      automation!,
      1_700_000_000_123,
      'scheduled'
    )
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
      expect(seeded.contentHash).toBe(hashPartsTreeUncached(loaded.root))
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
      expect(incrementalHash.contentHash).toBe(hashPartsTreeUncached(loaded.root))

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
})
