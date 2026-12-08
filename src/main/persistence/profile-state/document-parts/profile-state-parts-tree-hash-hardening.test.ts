import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import { openProfileStateDatabase } from '../database/profile-state-database'
import {
  PROFILE_STATE_DOCUMENT_PARTS_META_TABLE,
  PROFILE_STATE_DOCUMENT_PARTS_TABLE
} from '../database/profile-state-database-schema'
import { readProfileStateRevision } from '../database/profile-state-revision'
import {
  hashProfileStatePayload,
  ProfileStateDocumentCorruptionError
} from '../documents/profile-state-document-validation'
import { readProfileStateSnapshot } from '../documents/profile-state-documents'
import {
  prepareProfileStateDomainPatches,
  type ProfileStateDomainPatchOperation
} from '../documents/profile-state-domain-patches'
import { writeProfileStateDomains } from '../documents/profile-state-domain-writes'
import {
  forgetCommittedProfileStateDomains,
  peekCommittedPartsTreeForTests,
  profileStateWriterPatching,
  setPartsTreeFullHashCheckEveryNForTests,
  verifyCommittedPartsTreesOnIdle
} from '../documents/profile-state-patched-domains'
import { ProfileStateWriteWorkerClient } from '../writer/profile-state-writer-worker-client'
import { PROFILE_STATE_PART_ORDINAL_GAP } from './profile-state-document-part-ordinals'
import type { StoredPartRow } from './profile-state-document-parts-storage'
import {
  applyPatchToPartsTree,
  isPartsNode,
  partsLeaf,
  partsTreeFromStoredParts,
  partsTreeParts,
  type PartsNode
} from './profile-state-parts-tree'
import {
  computeMinMutatedOrdinal,
  hashPartsTreeIncremental,
  hashPartsTreeUncached,
  serializePartsTreeUncached,
  type PartsHashCheckpoint
} from './profile-state-parts-tree-hash'
import { planNestedAppendOrdinals } from './profile-state-parts-tree-nested-append'
import { hashPartsTree } from './profile-state-parts-tree-storage'

const tempDirs: string[] = []
const workerClients: ProfileStateWriteWorkerClient[] = []

afterEach(async () => {
  await Promise.all(workerClients.splice(0).map((client) => client.close().catch(() => {})))
  setPartsTreeFullHashCheckEveryNForTests(undefined)
  forgetCommittedProfileStateDomains()
  resetLayoutFallbackCounters()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pickInt(rng: () => number, maxExclusive: number): number {
  return Math.floor(rng() * maxExclusive)
}

function isArrayIndexKey(key: string): boolean {
  const parsed = Number(key)
  return Number.isInteger(parsed) && parsed >= 0 && parsed < 0xffff_ffff && String(parsed) === key
}

function rebuildStoredRows(root: PartsNode): {
  rows: Map<string, StoredPartRow>
  maxOrdinal: number
} {
  const rows = new Map<string, StoredPartRow>()
  let ordinal = 0
  for (const part of partsTreeParts(root)) {
    rows.set(part.key, { ordinal, hash: part.hash })
    ordinal += PROFILE_STATE_PART_ORDINAL_GAP
  }
  return { rows, maxOrdinal: ordinal - PROFILE_STATE_PART_ORDINAL_GAP }
}

const UTF8_SAMPLES = ['plain', '한글-워크트리', '🚀-split-pane', 'line\n"quoted"\\slash', '日本語']

function randomLeafPayload(rng: () => number, step: number): string {
  const tag = UTF8_SAMPLES[pickInt(rng, UTF8_SAMPLES.length)]!
  return JSON.stringify({
    step,
    tag,
    n: pickInt(rng, 10_000),
    pad: 'x'.repeat(pickInt(rng, 48))
  })
}

describe('parts-tree chunk hash cache hardening (H2)', () => {
  it('seeded random differential test: incremental chunk hash matches full uncached hash across updates, appends, tail/interior removes, reorders, and leaf-to-container transitions', () => {
    const rng = mulberry32(0x2026_1208)
    let totalReusedChunks = 0
    let leafToContainerOps = 0
    let reorderOps = 0
    let tailRemoveOps = 0
    let interiorRemoveOps = 0

    for (let round = 0; round < 6; round++) {
      const depth = round < 4 ? 2 : 1
      const mapNames =
        depth === 2 ? ['tabsByWorktree', 'terminalLayoutsByTabId', 'unifiedTabs'] : []
      const initialParts: { path: string[]; leaf: ReturnType<typeof partsLeaf> }[] = []

      if (depth === 2) {
        initialParts.push({ path: ['activeWorktreeId'], leaf: partsLeaf(JSON.stringify('wt-0')) })
        initialParts.push({ path: ['emptyMap'], leaf: partsLeaf('{}') })
        for (const mapName of mapNames) {
          const count = 90 + pickInt(rng, 120)
          for (let i = 0; i < count; i++) {
            initialParts.push({
              path: [mapName, `k-${i}`],
              leaf: partsLeaf(randomLeafPayload(rng, i))
            })
          }
        }
      } else {
        for (let i = 0; i < 180; i++) {
          initialParts.push({
            path: [`wt-${i}`],
            leaf: partsLeaf(randomLeafPayload(rng, i))
          })
        }
      }

      const root = partsTreeFromStoredParts(initialParts)
      let { rows, maxOrdinal } = rebuildStoredRows(root)
      const initial = hashPartsTreeIncremental(root, rows)
      expect(initial.contentHash).toBe(hashPartsTreeUncached(root))
      let checkpoints: PartsHashCheckpoint[] = initial.checkpoints
      let keySeq = 1000

      for (let step = 0; step < 350; step++) {
        const operations: ProfileStateDomainPatchOperation[] = []
        const opCount = rng() < 0.7 ? 1 : 2

        for (let opIdx = 0; opIdx < opCount; opIdx++) {
          if (depth === 1) {
            const keys = Object.keys(root.children)
            const roll = rng()
            if (roll < 0.35 && keys.length > 0) {
              // In-place update
              const key = keys[pickInt(rng, keys.length)]!
              operations.push({ kind: 'set', path: [key], payload: randomLeafPayload(rng, step) })
            } else if (roll < 0.55) {
              // Tail append
              const key = `wt-new-${keySeq++}`
              operations.push({ kind: 'set', path: [key], payload: randomLeafPayload(rng, step) })
            } else if (roll < 0.65) {
              // Array-index key insert (tests native JSON key ordering)
              const key = String(pickInt(rng, 25))
              operations.push({ kind: 'set', path: [key], payload: randomLeafPayload(rng, step) })
            } else if (roll < 0.78 && keys.length > 1) {
              // Tail remove
              const key = keys.at(-1)!
              operations.push({ kind: 'remove', path: [key] })
              tailRemoveOps++
              break
            } else if (roll < 0.9 && keys.length > 2) {
              // Interior remove
              const key = keys[pickInt(rng, keys.length - 1)]!
              operations.push({ kind: 'remove', path: [key] })
              interiorRemoveOps++
              break
            } else if (operations.length === 0 && keys.length > 2) {
              // Reorder non-array-index keys while preserving native JSON numeric-prefix order
              const numeric = keys.filter(isArrayIndexKey)
              const nonNumeric = keys.filter((k) => !isArrayIndexKey(k))
              if (nonNumeric.length >= 2) {
                const a = pickInt(rng, nonNumeric.length)
                const b = pickInt(rng, nonNumeric.length)
                ;[nonNumeric[a], nonNumeric[b]] = [nonNumeric[b]!, nonNumeric[a]!]
                operations.push({ kind: 'order', path: [], keys: [...numeric, ...nonNumeric] })
                reorderOps++
                break
              }
            }
            continue
          }

          // depth === 2
          const roll = rng()
          if (roll < 0.08) {
            // Root scalar update
            operations.push({
              kind: 'set',
              path: ['activeWorktreeId'],
              payload: JSON.stringify(`wt-${step}-${opIdx}`)
            })
            continue
          }
          if (roll < 0.14) {
            // Leaf-to-container and container-to-leaf transitions on root entries
            const target = rng() < 0.5 ? 'emptyMap' : 'dynamicContainer'
            const existing = root.children[target]
            if (existing && isPartsNode(existing)) {
              operations.push({
                kind: 'set',
                path: [target],
                payload: rng() < 0.5 ? '{}' : JSON.stringify(`scalar-${step}`)
              })
            } else {
              operations.push({
                kind: 'set',
                path: [target],
                payload: JSON.stringify({
                  [`a-${step}`]: { v: step },
                  [`b-${step}`]: { v: step + 1 }
                })
              })
            }
            leafToContainerOps++
            break
          }

          const mapName = mapNames[pickInt(rng, mapNames.length)]!
          const container = root.children[mapName]
          if (!container || !isPartsNode(container)) {
            operations.push({
              kind: 'set',
              path: [mapName],
              payload: JSON.stringify({ [`seed-${step}`]: { v: step } })
            })
            leafToContainerOps++
            break
          }
          const keys = Object.keys(container.children)
          if (roll < 0.45 && keys.length > 0) {
            // In-place leaf update
            const key = keys[pickInt(rng, keys.length)]!
            operations.push({
              kind: 'set',
              path: [mapName, key],
              payload: randomLeafPayload(rng, step)
            })
          } else if (roll < 0.65) {
            // Tail append
            const key = `k-new-${keySeq++}`
            operations.push({
              kind: 'set',
              path: [mapName, key],
              payload: randomLeafPayload(rng, step)
            })
          } else if (roll < 0.72) {
            // Array-index key insert
            const key = String(pickInt(rng, 20))
            operations.push({
              kind: 'set',
              path: [mapName, key],
              payload: randomLeafPayload(rng, step)
            })
          } else if (roll < 0.82 && keys.length > 1) {
            // Tail remove
            const key = keys.at(-1)!
            operations.push({ kind: 'remove', path: [mapName, key] })
            tailRemoveOps++
            break
          } else if (roll < 0.92 && keys.length > 2) {
            // Interior remove
            const key = keys[pickInt(rng, keys.length - 1)]!
            operations.push({ kind: 'remove', path: [mapName, key] })
            interiorRemoveOps++
            break
          } else if (operations.length === 0 && keys.length > 2) {
            // Reorder non-array-index keys
            const numeric = keys.filter(isArrayIndexKey)
            const nonNumeric = keys.filter((k) => !isArrayIndexKey(k))
            if (nonNumeric.length >= 2) {
              const a = pickInt(rng, nonNumeric.length)
              const b = pickInt(rng, nonNumeric.length)
              ;[nonNumeric[a], nonNumeric[b]] = [nonNumeric[b]!, nonNumeric[a]!]
              operations.push({
                kind: 'order',
                path: [mapName],
                keys: [...numeric, ...nonNumeric]
              })
              reorderOps++
              break
            }
          }
        }

        if (operations.length === 0) {
          continue
        }
        const [prepared] = prepareProfileStateDomainPatches([
          { domain: depth === 2 ? 'workspaceSession' : 'worktreeMeta', operations }
        ])
        const applied = applyPatchToPartsTree(root, prepared!, depth)
        if (!applied.changed) {
          continue
        }

        let minOrdinal = computeMinMutatedOrdinal(rows, applied.leafDelta)
        let appliedSimpleRows = false
        if (applied.leafDelta) {
          const nestedPlan = planNestedAppendOrdinals(
            rows,
            applied.leafDelta.nestedAppends,
            maxOrdinal
          )
          if (nestedPlan) {
            appliedSimpleRows = true
            maxOrdinal = nestedPlan.maxOrdinal
            for (const [key, leaf] of applied.leafDelta.updated) {
              rows.set(key, { ordinal: rows.get(key)!.ordinal, hash: leaf.hash })
            }
            for (let i = 0; i < applied.leafDelta.nestedAppends.length; i++) {
              const entry = applied.leafDelta.nestedAppends[i]!
              rows.set(entry.key, { ordinal: nestedPlan.ordinals[i]!, hash: entry.leaf.hash })
            }
            for (const [key, leaf] of applied.leafDelta.appended) {
              maxOrdinal += PROFILE_STATE_PART_ORDINAL_GAP
              rows.set(key, { ordinal: maxOrdinal, hash: leaf.hash })
            }
            for (const key of applied.leafDelta.removed) {
              rows.delete(key)
            }
          }
        }
        if (!appliedSimpleRows) {
          ;({ rows, maxOrdinal } = rebuildStoredRows(root))
          checkpoints = []
          minOrdinal = -Infinity
        }

        const incremental = hashPartsTreeIncremental(root, rows, checkpoints, minOrdinal)
        const uncached = hashPartsTreeUncached(root)
        const serializedHash = hashProfileStatePayload(serializePartsTreeUncached(root))
        expect(incremental.contentHash).toBe(uncached)
        expect(incremental.contentHash).toBe(serializedHash)
        expect(incremental.contentHash).toBe(hashPartsTree(root))
        checkpoints = incremental.checkpoints
        totalReusedChunks += incremental.reusedChunkBuffers
      }
    }

    expect(leafToContainerOps).toBeGreaterThan(20)
    expect(reorderOps).toBeGreaterThan(20)
    expect(tailRemoveOps).toBeGreaterThan(20)
    expect(interiorRemoveOps).toBeGreaterThan(20)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      expect(totalReusedChunks).toBeGreaterThan(500)
    }
  })

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'self-heals on the Nth patch when a cached chunkBuffer is corrupted: counts mismatch, drops cached tree, rewrites domain whole',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-parts-heal-patch-'))
      tempDirs.push(dir)
      const dbPath = join(dir, 'profile-state.db')
      const opened = openProfileStateDatabase(dbPath, 'heal-patch-test')
      try {
        const tabsByWorktree: Record<string, unknown> = {}
        for (let i = 0; i < 160; i++) {
          tabsByWorktree[`wt-${i}`] = [{ id: `tab-${i}`, title: `Tab ${i}` }]
        }
        const initialSession = { activeWorktreeId: 'wt-0', tabsByWorktree }

        // 1. Seed initial split domain and warm the committed tree + chunkBuffers via one patch.
        const rev1 = writeProfileStateDomains(opened.db, {
          expectedRevision: 0,
          replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(initialSession) }],
          patching: profileStateWriterPatching
        }).revision

        setPartsTreeFullHashCheckEveryNForTests(2)
        const rev2 = writeProfileStateDomains(opened.db, {
          expectedRevision: rev1,
          replacements: [],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                {
                  kind: 'set',
                  path: ['tabsByWorktree', 'wt-159'],
                  payload: JSON.stringify([{ id: 'tab-159', title: 'Warm' }])
                }
              ]
            }
          ],
          patching: profileStateWriterPatching
        }).revision

        // 2. Inject corruption into chunkBuffers[0] (covering wt-0..wt-63) on the live cached tree.
        const tree = peekCommittedPartsTreeForTests(opened.db, 'workspaceSession')
        expect(tree).toBeDefined()
        const tabsNode = tree!.root.children.tabsByWorktree
        expect(tabsNode && isPartsNode(tabsNode) && tabsNode.chunkBuffers?.[0]).toBeTruthy()
        if (tabsNode && isPartsNode(tabsNode) && tabsNode.chunkBuffers?.[0]) {
          tabsNode.chunkBuffers[0] = Buffer.from('CORRUPTED-CHUNK-BYTES', 'utf8')
        }

        // 3. Patch #2 touches activeWorktreeId (forces hashing tabsByWorktree from chunk 0) and hits N=2!
        const rev3 = writeProfileStateDomains(opened.db, {
          expectedRevision: rev2,
          replacements: [],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                { kind: 'set', path: ['activeWorktreeId'], payload: JSON.stringify('wt-healed') },
                {
                  kind: 'set',
                  path: ['tabsByWorktree', 'wt-159'],
                  payload: JSON.stringify([{ id: 'tab-159', title: 'AfterHeal' }])
                }
              ]
            }
          ],
          patching: profileStateWriterPatching
        }).revision

        expect(rev3).toBe(rev2 + 1)
        expect(readLayoutFallbackCounter('parts_tree.chunk_hash_mismatch')).toBe(1)
        // Cached tree was dropped so the next patch reloads clean parts from SQLite.
        expect(peekCommittedPartsTreeForTests(opened.db, 'workspaceSession')).toBeUndefined()

        // 4. Full snapshot read (simulating next app startup) passes hash verification with exact data!
        const snapshot = readProfileStateSnapshot(opened.db)
        const parsed: {
          workspaceSession: { activeWorktreeId: string; tabsByWorktree: Record<string, unknown> }
        } = JSON.parse(snapshot.json)
        expect(parsed.workspaceSession.activeWorktreeId).toBe('wt-healed')
        expect(parsed.workspaceSession.tabsByWorktree['wt-159']).toEqual([
          { id: 'tab-159', title: 'AfterHeal' }
        ])
        expect(parsed.workspaceSession.tabsByWorktree['wt-0']).toEqual([
          { id: 'tab-0', title: 'Tab 0' }
        ])
      } finally {
        opened.db.close()
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'self-heals while idle when stored contentHash or cached chunkBuffer is corrupted without moving revision',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-parts-heal-idle-'))
      tempDirs.push(dir)
      const dbPath = join(dir, 'profile-state.db')
      const opened = openProfileStateDatabase(dbPath, 'heal-idle-test')
      try {
        const tabsByWorktree: Record<string, unknown> = {}
        for (let i = 0; i < 160; i++) {
          tabsByWorktree[`wt-${i}`] = [{ id: `tab-${i}`, title: `Tab ${i}` }]
        }
        const initialSession = { activeWorktreeId: 'wt-0', tabsByWorktree }

        const rev1 = writeProfileStateDomains(opened.db, {
          expectedRevision: 0,
          replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(initialSession) }],
          patching: profileStateWriterPatching
        }).revision

        // Apply 1 warm patch with high N so periodic check did not run yet (needsIdleHashCheck = true).
        setPartsTreeFullHashCheckEveryNForTests(100)
        const rev2 = writeProfileStateDomains(opened.db, {
          expectedRevision: rev1,
          replacements: [],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                {
                  kind: 'set',
                  path: ['tabsByWorktree', 'wt-159'],
                  payload: JSON.stringify([{ id: 'tab-159', title: 'IdleCheck' }])
                }
              ]
            }
          ],
          patching: profileStateWriterPatching
        }).revision

        // Simulate a corrupted chunkBuffer + bad stored content_hash on disk (worst-case crash exposure).
        const badHash = '0'.repeat(64)
        const tree = peekCommittedPartsTreeForTests(opened.db, 'workspaceSession')!
        tree.contentHash = badHash
        const tabsNode = tree.root.children.tabsByWorktree
        if (tabsNode && isPartsNode(tabsNode) && tabsNode.chunkBuffers?.[0]) {
          tabsNode.chunkBuffers[0] = Buffer.from('STALE-CHUNK', 'utf8')
        }
        opened.db
          .prepare(
            `UPDATE ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE} SET content_hash = ? WHERE domain = ?`
          )
          .run(badHash, 'workspaceSession')

        // Before idle heal, startup load fails with corruption error!
        expect(() => readProfileStateSnapshot(opened.db)).toThrow(
          ProfileStateDocumentCorruptionError
        )

        // Idle check detects mismatch, drops cached tree, rewrites whole domain at the SAME revision.
        const repaired = verifyCommittedPartsTreesOnIdle(opened.db, rev2)
        expect(repaired).toEqual(['workspaceSession'])
        expect(readLayoutFallbackCounter('parts_tree.chunk_hash_mismatch')).toBe(1)
        expect(peekCommittedPartsTreeForTests(opened.db, 'workspaceSession')).toBeUndefined()
        expect(readProfileStateRevision(opened.db)).toBe(rev2)

        // Startup load now succeeds cleanly with exact right data!
        const snapshot = readProfileStateSnapshot(opened.db)
        const parsed: {
          workspaceSession: { tabsByWorktree: Record<string, unknown> }
        } = JSON.parse(snapshot.json)
        expect(parsed.workspaceSession.tabsByWorktree['wt-159']).toEqual([
          { id: 'tab-159', title: 'IdleCheck' }
        ])
      } finally {
        opened.db.close()
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'rolls back idle repair without deleting existing parts rows when writeProfileStateDomainParts returns undefined',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-parts-heal-rollback-'))
      tempDirs.push(dir)
      const dbPath = join(dir, 'profile-state.db')
      const opened = openProfileStateDatabase(dbPath, 'heal-rollback-test')
      try {
        const tabsByWorktree: Record<string, unknown> = {}
        for (let i = 0; i < 40; i++) {
          tabsByWorktree[`wt-${i}`] = [{ id: `tab-${i}`, title: `Initial ${i}` }]
        }
        const initialSession = { activeWorktreeId: 'wt-0', tabsByWorktree }

        // 1. Seed initial split domain (legacy row holds "Initial 39").
        const rev1 = writeProfileStateDomains(opened.db, {
          expectedRevision: 0,
          replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(initialSession) }],
          patching: profileStateWriterPatching
        }).revision

        // 2. Patch parts ahead of the legacy row ("PatchedInParts") with high N so needsIdleHashCheck is true.
        setPartsTreeFullHashCheckEveryNForTests(100)
        const rev2 = writeProfileStateDomains(opened.db, {
          expectedRevision: rev1,
          replacements: [],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                {
                  kind: 'set',
                  path: ['tabsByWorktree', 'wt-39'],
                  payload: JSON.stringify([{ id: 'tab-39', title: 'PatchedInParts' }])
                }
              ]
            }
          ],
          patching: profileStateWriterPatching
        }).revision

        const countParts = (): number => {
          const row = opened.db
            .prepare(
              `SELECT COUNT(*) AS count FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} WHERE domain = ?`
            )
            .get('workspaceSession')
          return typeof row === 'object' &&
            row !== null &&
            'count' in row &&
            typeof row.count === 'number'
            ? row.count
            : -1
        }
        const partsCountBefore = countParts()
        expect(partsCountBefore).toBeGreaterThan(40)

        // 3. Inject non-canonical JSON whitespace into a cached leaf + bad contentHash so
        // writeProfileStateDomainParts returns undefined after deleting parts inside the transaction.
        const tree = peekCommittedPartsTreeForTests(opened.db, 'workspaceSession')!
        tree.contentHash = '0'.repeat(64)
        const tabsNode = tree.root.children.tabsByWorktree
        expect(tabsNode && isPartsNode(tabsNode)).toBe(true)
        if (tabsNode && isPartsNode(tabsNode)) {
          tabsNode.children['wt-39'] = partsLeaf('[{ "id": "tab-39", "title": "PatchedInParts" }]')
        }

        // 4. Idle repair must throw so withProfileStateWriteTransaction rolls back the parts deletion.
        expect(() => verifyCommittedPartsTreesOnIdle(opened.db, rev2)).toThrow(
          /Profile state parts are not writable: workspaceSession/
        )
        expect(countParts()).toBe(partsCountBefore)
        expect(readLayoutFallbackCounter('parts_tree.chunk_hash_mismatch')).toBe(0)

        // 5. Domain still reads the newer parts row ("PatchedInParts"), NOT the older legacy row ("Initial 39").
        const snapshot = readProfileStateSnapshot(opened.db)
        const parsed: {
          workspaceSession: { tabsByWorktree: Record<string, unknown> }
        } = JSON.parse(snapshot.json)
        expect(parsed.workspaceSession.tabsByWorktree['wt-39']).toEqual([
          { id: 'tab-39', title: 'PatchedInParts' }
        ])
      } finally {
        opened.db.close()
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'forwards worker parts-hash-mismatch diagnostic events to main fallback counters without faulting connection',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-parts-event-'))
      tempDirs.push(dir)
      const workerScript = join(dir, 'event-worker.cjs')
      writeFileSync(
        workerScript,
        `
const { parentPort, workerData } = require('node:worker_threads')
parentPort.postMessage({ id: 0, ok: true, revision: workerData.revision })
parentPort.on('message', (req) => {
  if (req.command === 'assert-revision') {
    parentPort.postMessage({ event: 'parts-hash-mismatch', domain: 'workspaceSession', trigger: 'patch' })
    parentPort.postMessage({ id: req.id, ok: true, revision: workerData.revision })
  } else if (req.command === 'close') {
    parentPort.postMessage({ id: req.id, ok: true, revision: workerData.revision })
    parentPort.close()
  }
})
`
      )
      const client = new ProfileStateWriteWorkerClient(
        { databasePath: join(dir, 'unused.db'), profileId: 'event-test', revision: 1 },
        { workerPath: workerScript }
      )
      workerClients.push(client)
      await client.ready
      expect(await client.assertCurrentRevision()).toBe(1)
      expect(readLayoutFallbackCounter('parts_tree.chunk_hash_mismatch')).toBe(1)
      await client.close()
    }
  )
})
