import type Database from '../../../sqlite/sync-database'
import {
  writeProfileStateDomainParts,
  type StoredProfileStateDomainParts
} from '../document-parts/profile-state-document-parts-storage'
import type { PartsTreeLeafDelta } from '../document-parts/profile-state-parts-tree'
import type { PartsHashCheckpoint } from '../document-parts/profile-state-parts-tree-hash'
import {
  maxStoredRowOrdinal,
  partsTreeFromWrittenParts,
  writeCommittedPartsTree,
  type CommittedPartsTree
} from '../document-parts/profile-state-parts-tree-storage'
import { isPatchedSaveDomain } from '../../profile-save-domains'
import type { ProfileStateAutomationRunsPatch } from '../automation-runs/profile-state-automation-runs-model'
import type {
  CommittedAutomationRunsCheckpoints,
  PreparedAutomationRunsPatch
} from '../automation-runs/profile-state-automation-runs-patch-apply'
import type { PreparedProfileStateDomainPatch } from './profile-state-domain-patches'
import type { PreparedProfileStateMutation } from './profile-state-domain-write-validation'

/** A patch applied to stored parts: only the touched parts change, nothing is re-serialized whole. */
export type PreparedPartsPatch = {
  kind: 'parts'
  domain: string
  domainVersion: number
  previous: CommittedPartsTree
  /** sha256 of the patched document; equals previous.contentHash when nothing changed. */
  contentHash: string
  leafDelta?: PartsTreeLeafDelta
  hashCheckpoints?: PartsHashCheckpoint[]
  /** Set on chunk-hash mismatch to drop the cached tree and rewrite the domain whole from live leaves. */
  forceWholeRewritePayload?: string
}

/** The writer's patch support; only the writer worker sends patches. */
export type ProfileStateDomainPatching = {
  prepare: (
    db: Database.Database,
    patch: PreparedProfileStateDomainPatch
  ) => PreparedProfileStateMutation | PreparedPartsPatch
  writePatch: (
    db: Database.Database,
    patch: PreparedPartsPatch,
    revision: number
  ) => CommittedPartsTree | undefined
  /** The tree for a patched domain just written whole, so the next patch needs no read. */
  keepWritten: (
    domain: string,
    written: StoredProfileStateDomainParts,
    stored: { contentHash: string; revision: number; legacyRevision: number }
  ) => CommittedPartsTree | undefined
  /** `rewritten` domains with no tree in `trees` lose any copy kept before this write. */
  remember: (
    db: Database.Database,
    trees: ReadonlyMap<string, CommittedPartsTree>,
    rewritten: ReadonlySet<string>
  ) => void
  prepareAutomationRunsPatch: (
    db: Database.Database,
    patch: ProfileStateAutomationRunsPatch,
    domainVersion: number,
    now: () => number,
    actualRevision: number
  ) => PreparedAutomationRunsPatch
  applyAutomationRunsPatch: (
    db: Database.Database,
    preparation: PreparedAutomationRunsPatch,
    nextRevision: number,
    now: number
  ) => CommittedAutomationRunsCheckpoints
  rememberAutomationRunsCheckpoints: (
    db: Database.Database,
    committed: CommittedAutomationRunsCheckpoints
  ) => void
  forgetAutomationRunsCheckpoints: (db?: Database.Database) => void
}

export function writePartsPatch(
  db: Database.Database,
  patch: PreparedPartsPatch,
  revision: number
): CommittedPartsTree | undefined {
  if (patch.forceWholeRewritePayload !== undefined) {
    const written = writeProfileStateDomainParts(db, {
      domain: patch.domain,
      payload: patch.forceWholeRewritePayload,
      value: JSON.parse(patch.forceWholeRewritePayload),
      payloadHash: patch.contentHash,
      domainVersion: patch.domainVersion,
      revision,
      updatedAt: Date.now(),
      legacyRevision: patch.previous.legacyRevision,
      diffExisting: false
    })
    if (!written) {
      throw new Error(`Profile state parts are not writable: ${patch.domain}`)
    }
    // Drop the cached tree so the next patch reloads clean parts from SQLite.
    return undefined
  }
  const committed = writeCommittedPartsTree(
    db,
    patch.domain,
    patch.previous,
    patch.previous.root,
    {
      domainVersion: patch.domainVersion,
      revision,
      updatedAt: Date.now(),
      contentHash: patch.contentHash,
      legacyRevision: patch.previous.legacyRevision
    },
    patch.leafDelta,
    patch.hashCheckpoints
  )
  committed.patchesSinceFullHashCheck = patch.previous.patchesSinceFullHashCheck
  committed.needsIdleHashCheck = patch.previous.needsIdleHashCheck
  return committed
}

export function keepWrittenPatchedParts(
  domain: string,
  written: StoredProfileStateDomainParts,
  stored: { contentHash: string; revision: number; legacyRevision: number }
): CommittedPartsTree | undefined {
  if (!isPatchedSaveDomain(domain)) {
    return undefined
  }
  // Only an object domain takes patches; anything else is stored as a lone root part.
  const [first] = written.parts
  return first?.key === '[]' && first.payload !== '{}'
    ? undefined
    : {
        root: partsTreeFromWrittenParts(domain, written),
        rows: written.rows,
        maxOrdinal: maxStoredRowOrdinal(written.rows),
        ...stored
      }
}
