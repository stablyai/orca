import { createHash } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'
import { PROFILE_STATE_DOCUMENT_PARTS_TABLE } from '../database/profile-state-database-schema'
import {
  hashProfileStatePayload,
  isRecord,
  ProfileStateDocumentCorruptionError
} from '../documents/profile-state-document-validation'
import {
  emitProfileStateDomainPayload,
  hasProfileStateDocumentPartsTables,
  type ProfileStateDocumentPathPart
} from './profile-state-document-parts'
import {
  partsLeaf,
  partsTreeFromStoredParts,
  partsTreeParts,
  type PartsNode,
  type PartsTreeLeafDelta
} from './profile-state-parts-tree'
import { planNestedAppendOrdinals } from './profile-state-parts-tree-nested-append'
import { PROFILE_STATE_PART_ORDINAL_GAP } from './profile-state-document-part-ordinals'
import type { PartsHashCheckpoint } from './profile-state-parts-tree-hash'
import {
  UPSERT_PROFILE_STATE_PARTS_META_SQL,
  writeProfileStateDomainParts,
  type StoredPartRow,
  type StoredProfileStateDomainParts
} from './profile-state-document-parts-storage'

/** A split domain as the writer last committed it: the tree to patch and the rows it is stored as. */
export type CommittedPartsTree = {
  root: PartsNode
  rows: Map<string, StoredPartRow>
  maxOrdinal: number
  hashCheckpoints?: PartsHashCheckpoint[]
  contentHash: string
  /** The meta row's revision; another writer can restore the same content with different rows. */
  revision: number
  legacyRevision: number
  /** Incremental patches applied since the last full uncached hash audit. */
  patchesSinceFullHashCheck?: number
  /** True once incrementally hashed and awaiting a full-hash verification while idle. */
  needsIdleHashCheck?: boolean
}

export function maxStoredRowOrdinal(rows: ReadonlyMap<string, StoredPartRow>): number {
  let max = -PROFILE_STATE_PART_ORDINAL_GAP
  for (const { ordinal } of rows.values()) {
    if (ordinal > max) {
      max = ordinal
    }
  }
  return max
}

function parsePath(key: string, domain: string): string[] {
  let path: unknown
  try {
    path = JSON.parse(key)
  } catch {
    path = undefined
  }
  if (!Array.isArray(path) || !path.every((segment) => typeof segment === 'string')) {
    throw new ProfileStateDocumentCorruptionError(
      `Profile state document part key is invalid: ${domain}`,
      domain
    )
  }
  return path
}

function hashPathParts(parts: Iterable<ProfileStateDocumentPathPart>): string {
  const hash = createHash('sha256')
  emitProfileStateDomainPayload(parts, (piece) => hash.update(piece, 'utf8'))
  return hash.digest('hex')
}

/** sha256 of the document the tree stores, streamed so the whole text is never built. */
export function hashPartsTree(root: PartsNode): string {
  return hashPathParts(partsTreeParts(root))
}

/** The tree for parts this writer just stored whole, so the next patch needs no read. */
export function partsTreeFromWrittenParts(
  domain: string,
  written: StoredProfileStateDomainParts
): PartsNode {
  return partsTreeFromStoredParts(
    written.parts.map((part) => ({
      path: part.path ?? parsePath(part.key, domain),
      leaf: partsLeaf(part.payload, part.hash)
    }))
  )
}

/** Loads authoritative parts into a tree, checking each row and the whole document's hash. */
export function readCommittedPartsTree(
  db: Database.Database,
  domain: string,
  stored: { contentHash: string; revision: number; legacyRevision: number }
): CommittedPartsTree {
  const rows = new Map<string, StoredPartRow>()
  const parts: { path: string[]; leaf: ReturnType<typeof partsLeaf> }[] = []
  for (const row of db
    .prepare(
      `SELECT part_key, ordinal, payload, content_hash FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE}
       WHERE domain = ? ORDER BY ordinal`
    )
    .iterate(domain)) {
    if (
      !isRecord(row) ||
      typeof row.part_key !== 'string' ||
      typeof row.payload !== 'string' ||
      row.content_hash !== hashProfileStatePayload(row.payload)
    ) {
      throw new ProfileStateDocumentCorruptionError(
        `Profile state document part is invalid: ${domain}`,
        domain
      )
    }
    rows.set(row.part_key, { ordinal: Number(row.ordinal), hash: row.content_hash })
    parts.push({
      path: parsePath(row.part_key, domain),
      leaf: partsLeaf(row.payload, row.content_hash)
    })
  }
  // Hash in stored order, as readers assemble it; the tree would re-sort integer-like keys.
  if (
    hashPathParts(parts.map(({ path, leaf }) => ({ path, payload: leaf.payload }))) !==
    stored.contentHash
  ) {
    throw new ProfileStateDocumentCorruptionError(
      `Profile state document parts hash mismatch: ${domain}`,
      domain
    )
  }
  return {
    root: partsTreeFromStoredParts(parts),
    rows,
    maxOrdinal: maxStoredRowOrdinal(rows),
    contentHash: stored.contentHash,
    revision: stored.revision,
    legacyRevision: stored.legacyRevision
  }
}

function canApplyLeafDelta(
  rows: ReadonlyMap<string, StoredPartRow>,
  delta: PartsTreeLeafDelta
): boolean {
  for (const key of delta.updated.keys()) {
    if (!rows.has(key)) {
      return false
    }
  }
  for (const key of delta.removed) {
    if (!rows.has(key)) {
      return false
    }
  }
  for (const key of delta.appended.keys()) {
    if (rows.has(key)) {
      return false
    }
  }
  return true
}

/** Stores a patched tree, writing only the rows whose content or position changed. */
export function writeCommittedPartsTree(
  db: Database.Database,
  domain: string,
  previous: CommittedPartsTree,
  root: PartsNode,
  meta: {
    domainVersion: number
    revision: number
    updatedAt: number
    contentHash: string
    legacyRevision: number
  },
  leafDelta?: PartsTreeLeafDelta,
  hashCheckpoints?: PartsHashCheckpoint[]
): CommittedPartsTree {
  const nestedPlan =
    leafDelta &&
    hasProfileStateDocumentPartsTables(db) &&
    canApplyLeafDelta(previous.rows, leafDelta)
      ? planNestedAppendOrdinals(previous.rows, leafDelta.nestedAppends, previous.maxOrdinal)
      : undefined
  if (leafDelta && nestedPlan !== undefined) {
    let { maxOrdinal } = nestedPlan
    if (leafDelta.updated.size > 0) {
      const updatePayload = db.prepare(
        `UPDATE ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} SET payload = ?, content_hash = ?
         WHERE domain = ? AND part_key = ?`
      )
      for (const [key, leaf] of leafDelta.updated) {
        const prev = previous.rows.get(key)!
        updatePayload.run(leaf.payload, leaf.hash, domain, key)
        previous.rows.set(key, { ordinal: prev.ordinal, hash: leaf.hash })
      }
    }
    if (leafDelta.nestedAppends.length > 0 || leafDelta.appended.size > 0) {
      const insert = db.prepare(
        `INSERT INTO ${PROFILE_STATE_DOCUMENT_PARTS_TABLE}
         (domain, part_key, ordinal, payload, content_hash) VALUES (?, ?, ?, ?, ?)`
      )
      for (let i = 0; i < leafDelta.nestedAppends.length; i++) {
        const { key, leaf } = leafDelta.nestedAppends[i]!
        const ordinal = nestedPlan.ordinals[i]!
        insert.run(domain, key, ordinal, leaf.payload, leaf.hash)
        previous.rows.set(key, { ordinal, hash: leaf.hash })
      }
      for (const [key, leaf] of leafDelta.appended) {
        maxOrdinal += PROFILE_STATE_PART_ORDINAL_GAP
        insert.run(domain, key, maxOrdinal, leaf.payload, leaf.hash)
        previous.rows.set(key, { ordinal: maxOrdinal, hash: leaf.hash })
      }
    }
    if (leafDelta.removed.size > 0) {
      const remove = db.prepare(
        `DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} WHERE domain = ? AND part_key = ?`
      )
      for (const key of leafDelta.removed) {
        remove.run(domain, key)
        previous.rows.delete(key)
      }
    }
    db.prepare(UPSERT_PROFILE_STATE_PARTS_META_SQL).run(
      domain,
      meta.domainVersion,
      meta.revision,
      meta.updatedAt,
      meta.contentHash,
      meta.legacyRevision
    )
    return {
      root,
      rows: previous.rows,
      maxOrdinal,
      hashCheckpoints,
      contentHash: meta.contentHash,
      revision: meta.revision,
      legacyRevision: meta.legacyRevision
    }
  }
  const written = writeProfileStateDomainParts(db, {
    domain,
    payloadHash: meta.contentHash,
    domainVersion: meta.domainVersion,
    revision: meta.revision,
    updatedAt: meta.updatedAt,
    legacyRevision: meta.legacyRevision,
    hashedParts: [...partsTreeParts(root)],
    storedRows: previous.rows
  })
  if (!written) {
    throw new Error(`Profile state parts are not writable: ${domain}`)
  }
  return {
    root,
    rows: written.rows,
    maxOrdinal: maxStoredRowOrdinal(written.rows),
    contentHash: meta.contentHash,
    revision: meta.revision,
    legacyRevision: meta.legacyRevision
  }
}
