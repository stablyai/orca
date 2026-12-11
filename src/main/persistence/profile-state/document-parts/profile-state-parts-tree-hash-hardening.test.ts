import { afterEach, describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { hashProfileStatePayload } from '../documents/profile-state-document-validation'
import {
  prepareProfileStateDomainPatches,
  type ProfileStateDomainPatchOperation
} from '../documents/profile-state-domain-patches'
import { forgetCommittedProfileStateDomains } from '../documents/profile-state-patched-domains'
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
  type PartsHashCheckpoint
} from './profile-state-parts-tree-hash'
import {
  hashPartsTreeUncached,
  serializePartsTreeUncached
} from './profile-state-parts-tree-uncached.test-fixture'
import { planNestedAppendOrdinals } from './profile-state-parts-tree-nested-append'
import { hashPartsTree } from './profile-state-parts-tree-storage'

afterEach(() => {
  forgetCommittedProfileStateDomains()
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
})
