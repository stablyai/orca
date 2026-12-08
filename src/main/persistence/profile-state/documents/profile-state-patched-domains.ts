import { isMainThread } from 'node:worker_threads'
import type Database from '../../../sqlite/sync-database'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  applyProfileStateAutomationRunsPatch,
  forgetCommittedAutomationRunsCheckpoints,
  prepareProfileStateAutomationRunsPatch,
  rememberCommittedAutomationRunsCheckpoints
} from '../automation-runs/profile-state-automation-runs-patch'
import {
  readSplitDomainWriteState,
  writeProfileStateDomainParts
} from '../document-parts/profile-state-document-parts-storage'
import { PROFILE_STATE_SPLIT_DOMAIN_DEPTHS } from '../document-parts/profile-state-document-parts'
import { applyPatchToPartsTree } from '../document-parts/profile-state-parts-tree'
import {
  computeMinMutatedOrdinal,
  hashPartsTreeIncremental,
  hashPartsTreeUncached,
  serializePartsTreeUncached
} from '../document-parts/profile-state-parts-tree-hash'
import {
  readCommittedPartsTree,
  type CommittedPartsTree
} from '../document-parts/profile-state-parts-tree-storage'
import { PROFILE_STATE_DOCUMENT_VERSION } from '../database/profile-state-database-schema'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { withProfileStateWriteTransaction } from '../database/profile-state-write-transaction'
import {
  hashProfileStatePayload,
  validateProfileStateDocumentRow
} from './profile-state-document-validation'
import { recordPartsTreeChunkHashMismatch } from '../writer/profile-state-writer-diagnostics'
import {
  applyProfileStateDomainPatch,
  type PreparedProfileStateDomainPatch
} from './profile-state-domain-patches'
import {
  prepareProfileStateDomainMutation,
  type PreparedProfileStateMutation
} from './profile-state-domain-write-validation'
import {
  keepWrittenPatchedParts,
  writePartsPatch,
  type PreparedPartsPatch,
  type ProfileStateDomainPatching
} from './profile-state-split-domain-writes'

/** Periodic full-hash check cadence in the writer worker (~21 ms off main at 16 MB). */
export const PARTS_TREE_FULL_HASH_CHECK_EVERY_N_PATCHES = 32

export type PartsTreeHashMismatchEvent = {
  domain: string
  trigger: 'patch' | 'idle'
}

let partsTreeFullHashCheckEveryN = PARTS_TREE_FULL_HASH_CHECK_EVERY_N_PATCHES
let partsTreeHashMismatchListener: ((event: PartsTreeHashMismatchEvent) => void) | undefined

export function setPartsTreeHashMismatchListener(
  listener: ((event: PartsTreeHashMismatchEvent) => void) | undefined
): void {
  partsTreeHashMismatchListener = listener
}

/** Override periodic full-hash check cadence in tests; pass undefined to restore default. */
export function setPartsTreeFullHashCheckEveryNForTests(cadence: number | undefined): void {
  partsTreeFullHashCheckEveryN = Math.max(1, cadence ?? PARTS_TREE_FULL_HASH_CHECK_EVERY_N_PATCHES)
}

function reportPartsTreeHashMismatch(domain: string, trigger: 'patch' | 'idle'): void {
  if (partsTreeHashMismatchListener) {
    partsTreeHashMismatchListener({ domain, trigger })
    return
  }
  if (isMainThread) {
    recordLayoutFallback('parts_tree.chunk_hash_mismatch')
    recordPartsTreeChunkHashMismatch(domain, trigger)
  }
}

// The writer's own copy of each patched domain as last committed, so the next patch skips
// reading, verifying and splitting the stored parts. Checked against the stored revision and hash before use.
let committedTrees = new WeakMap<Database.Database, Map<string, CommittedPartsTree>>()

/** Test-only handle for injecting cache corruption against a live committed tree. */
export function peekCommittedPartsTreeForTests(
  db: Database.Database,
  domain: string
): CommittedPartsTree | undefined {
  return committedTrees.get(db)?.get(domain)
}

function takeCommittedTree(
  db: Database.Database,
  domain: string,
  stored: { contentHash: string; revision: number; legacyRevision: number }
): CommittedPartsTree {
  const committed = committedTrees.get(db)?.get(domain)
  // Patching mutates the tree, so it leaves the cache until the transaction commits.
  committedTrees.get(db)?.delete(domain)
  return committed?.revision === stored.revision &&
    committed.contentHash === stored.contentHash &&
    committed.legacyRevision === stored.legacyRevision
    ? committed
    : readCommittedPartsTree(db, domain, stored)
}

/** Call after the transaction that wrote these domains committed. */
export function rememberCommittedPartsTrees(
  db: Database.Database,
  trees: ReadonlyMap<string, CommittedPartsTree>,
  rewritten: ReadonlySet<string>
): void {
  for (const domain of rewritten) {
    if (!trees.has(domain)) {
      committedTrees.get(db)?.delete(domain)
    }
  }
  let domains = committedTrees.get(db)
  if (!domains) {
    domains = new Map()
    committedTrees.set(db, domains)
  }
  for (const [domain, tree] of trees) {
    domains.set(domain, tree)
  }
}

function readLegacyDomainValue(db: Database.Database, domain: string): unknown {
  const row = db
    .prepare(
      `SELECT domain, payload, domain_version, revision, updated_at, content_hash
       FROM profile_state_documents WHERE domain = ?`
    )
    .get(domain)
  if (row === undefined) {
    throw new Error(`Profile state patch has no stored domain: ${domain}`)
  }
  return validateProfileStateDocumentRow(row, { retainParsedValue: true }).value
}

/** The patched domain, prepared here in the writer so the main thread never serializes it. */
export function preparePatchedProfileStateDomain(
  db: Database.Database,
  patch: PreparedProfileStateDomainPatch
): PreparedProfileStateMutation | PreparedPartsPatch {
  const split = readSplitDomainWriteState(db, patch.domain)
  if (split.kind === 'parts') {
    const previous = takeCommittedTree(db, patch.domain, split)
    const depth = PROFILE_STATE_SPLIT_DOMAIN_DEPTHS.get(patch.domain)!
    const applied = applyPatchToPartsTree(previous.root, patch, depth)
    if (!applied.changed) {
      return {
        kind: 'parts',
        domain: patch.domain,
        domainVersion: PROFILE_STATE_DOCUMENT_VERSION,
        previous,
        contentHash: previous.contentHash,
        hashCheckpoints: previous.hashCheckpoints
      }
    }
    const minOrdinal = computeMinMutatedOrdinal(previous.rows, applied.leafDelta)
    const hashed = hashPartsTreeIncremental(
      previous.root,
      previous.rows,
      previous.hashCheckpoints,
      minOrdinal
    )
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const patchesSinceCheck = (previous.patchesSinceFullHashCheck ?? 0) + 1
      if (patchesSinceCheck >= partsTreeFullHashCheckEveryN) {
        const fullHash = hashPartsTreeUncached(previous.root)
        if (fullHash !== hashed.contentHash) {
          reportPartsTreeHashMismatch(patch.domain, 'patch')
          const wholePayload = serializePartsTreeUncached(previous.root)
          return {
            kind: 'parts',
            domain: patch.domain,
            domainVersion: PROFILE_STATE_DOCUMENT_VERSION,
            previous,
            contentHash: hashProfileStatePayload(wholePayload),
            forceWholeRewritePayload: wholePayload
          }
        }
        previous.patchesSinceFullHashCheck = 0
        previous.needsIdleHashCheck = false
      } else {
        previous.patchesSinceFullHashCheck = patchesSinceCheck
        previous.needsIdleHashCheck = true
      }
    }
    previous.hashCheckpoints = hashed.checkpoints
    return {
      kind: 'parts',
      domain: patch.domain,
      domainVersion: PROFILE_STATE_DOCUMENT_VERSION,
      previous,
      contentHash: hashed.contentHash,
      leafDelta: applied.leafDelta,
      hashCheckpoints: hashed.checkpoints
    }
  }
  // The legacy row is authoritative (an older build wrote it): rebuild the whole domain once.
  const value = applyProfileStateDomainPatch(readLegacyDomainValue(db, patch.domain), patch)
  return prepareProfileStateDomainMutation(
    { domain: patch.domain, payload: JSON.stringify(value) },
    { value }
  )
}

/** Patch support for the writer worker; main never applies patches. */
export const profileStateWriterPatching: ProfileStateDomainPatching = {
  prepare: preparePatchedProfileStateDomain,
  writePatch: writePartsPatch,
  keepWritten: keepWrittenPatchedParts,
  remember: rememberCommittedPartsTrees,
  prepareAutomationRunsPatch: prepareProfileStateAutomationRunsPatch,
  applyAutomationRunsPatch: applyProfileStateAutomationRunsPatch,
  rememberAutomationRunsCheckpoints: rememberCommittedAutomationRunsCheckpoints,
  forgetAutomationRunsCheckpoints: forgetCommittedAutomationRunsCheckpoints
}

/**
 * Idle full-hash audit in the writer worker: verifies cached chunk hashes and stored contentHash
 * against a full uncached walk. On mismatch: drops the cached tree, rewrites the domain whole at
 * the same revision (logical content unchanged), and reports the mismatch.
 */
export function verifyCommittedPartsTreesOnIdle(
  db: Database.Database,
  expectedRevision: number
): string[] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return []
  }
  const domains = committedTrees.get(db)
  if (!domains || domains.size === 0) {
    return []
  }
  const repaired: string[] = []
  for (const [domain, tree] of domains) {
    if (!tree.needsIdleHashCheck) {
      continue
    }
    const expectedHash = hashPartsTreeUncached(tree.root)
    const cachedHash = hashPartsTreeIncremental(tree.root, tree.rows, [], -Infinity).contentHash
    if (tree.contentHash === expectedHash && cachedHash === expectedHash) {
      tree.needsIdleHashCheck = false
      tree.patchesSinceFullHashCheck = 0
      continue
    }
    domains.delete(domain)
    const wholePayload = serializePartsTreeUncached(tree.root)
    const verifiedHash = hashProfileStatePayload(wholePayload)
    let didRepair = false
    withProfileStateWriteTransaction(db, () => {
      if (readProfileStateRevision(db) !== expectedRevision) {
        return
      }
      const split = readSplitDomainWriteState(db, domain)
      if (split.kind !== 'parts' || split.revision !== tree.revision) {
        return
      }
      const written = writeProfileStateDomainParts(db, {
        domain,
        payload: wholePayload,
        value: JSON.parse(wholePayload),
        payloadHash: verifiedHash,
        domainVersion: PROFILE_STATE_DOCUMENT_VERSION,
        revision: tree.revision,
        updatedAt: Date.now(),
        legacyRevision: tree.legacyRevision,
        diffExisting: false
      })
      if (!written) {
        throw new Error(`Profile state parts are not writable: ${domain}`)
      }
      didRepair = true
    })
    if (didRepair) {
      reportPartsTreeHashMismatch(domain, 'idle')
      repaired.push(domain)
    }
  }
  return repaired
}

/** After a complete write: main saves the session whole next, so the old copies only hold memory. */
export function forgetCommittedProfileStateDomains(): void {
  committedTrees = new WeakMap()
  forgetCommittedAutomationRunsCheckpoints()
}
