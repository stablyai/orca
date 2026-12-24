import type Database from '../../../sqlite/sync-database'
import {
  assembleProfileStateDomainPayload,
  hasProfileStateDocumentPartsTables,
  isProfileStateSplitDomain,
  matchesProfileStateDomainPayload,
  PROFILE_STATE_SPLIT_DOMAIN_DEPTHS,
  type ProfileStateDocumentPart,
  splitProfileStateDomainPathParts
} from './profile-state-document-parts'
import {
  hashProfileStatePayload,
  ProfileStateDocumentCorruptionError,
  type ProfileStateDocument
} from '../documents/profile-state-document-validation'
import {
  PROFILE_STATE_DOCUMENT_PARTS_META_TABLE,
  PROFILE_STATE_DOCUMENT_PARTS_TABLE
} from '../database/profile-state-database-schema'
import { assignProfileStatePartOrdinals } from './profile-state-document-part-ordinals'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

type PartsMeta = {
  domainVersion: number
  revision: number
  updatedAt: number
  contentHash: string
  legacyRevision: number | null
}

function readPartsMeta(db: Database.Database, domain: string): PartsMeta | undefined {
  if (!hasProfileStateDocumentPartsTables(db)) {
    return undefined
  }
  const row = db
    .prepare(
      `SELECT domain_version, revision, updated_at, content_hash, legacy_revision
       FROM ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE} WHERE domain = ?`
    )
    .get(domain)
  if (row === undefined) {
    return undefined
  }
  const r = isPlainRecord(row) ? row : undefined
  const domainVersion = r ? safeInteger(r.domain_version) : undefined
  const revision = r ? safeInteger(r.revision) : undefined
  const updatedAt = r ? safeInteger(r.updated_at) : undefined
  const legacyRevision = r ? safeInteger(r.legacy_revision) : undefined
  const hash = r && typeof r.content_hash === 'string' ? r.content_hash : undefined
  if (
    !r ||
    // Same bounds as an ordinary document row, which this metadata stands in for.
    !domainVersion ||
    domainVersion < 1 ||
    !revision ||
    revision < 1 ||
    updatedAt === undefined ||
    updatedAt < 0 ||
    !hash ||
    !/^[a-f0-9]{64}$/.test(hash) ||
    (r.legacy_revision !== null && (!legacyRevision || legacyRevision < 1))
  ) {
    throw new ProfileStateDocumentCorruptionError(
      `Profile state document parts metadata is invalid: ${domain}`,
      domain
    )
  }
  return {
    domainVersion,
    revision,
    updatedAt,
    contentHash: hash,
    legacyRevision: legacyRevision ?? null
  }
}

export function safeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

function readLegacyRevision(db: Database.Database, domain: string): number | null {
  const row = db
    .prepare('SELECT revision FROM profile_state_documents WHERE domain = ?')
    .get(domain)
  return (isPlainRecord(row) ? safeInteger(row.revision) : undefined) ?? null
}

/** Parts win only while the legacy row is the one this layout last synced. */
function authoritativeMeta(
  db: Database.Database,
  domain: string,
  legacyRevision: number | null
): PartsMeta | undefined {
  const meta = readPartsMeta(db, domain)
  return meta !== undefined && legacyRevision !== null && meta.legacyRevision === legacyRevision
    ? meta
    : undefined
}

export const UPSERT_PROFILE_STATE_PARTS_META_SQL = `INSERT INTO ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE}
  (domain, domain_version, revision, updated_at, content_hash, legacy_revision)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(domain) DO UPDATE SET
    domain_version = excluded.domain_version, revision = excluded.revision,
    updated_at = excluded.updated_at, content_hash = excluded.content_hash,
    legacy_revision = excluded.legacy_revision`

/** Reassembled document for a split domain, or undefined when its legacy row is authoritative. */
export function readProfileStateSplitDocument(
  db: Database.Database,
  domain: string,
  legacyRevision: number
): ProfileStateDocument | undefined {
  if (!isProfileStateSplitDomain(domain)) {
    return undefined
  }
  const meta = authoritativeMeta(db, domain, legacyRevision)
  if (!meta) {
    return undefined
  }
  const rows = db
    .prepare(
      `SELECT part_key, payload, content_hash FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE}
       WHERE domain = ? ORDER BY ordinal`
    )
    .iterate(domain)
  let payload: string
  try {
    payload = assembleProfileStateDomainPayload(readParts(rows, domain))
  } catch (error) {
    // Keep SQLite read failures and per-part corruption distinct from malformed JSON keys.
    if (!(error instanceof SyntaxError || error instanceof RangeError)) {
      throw error
    }
    throw new ProfileStateDocumentCorruptionError(
      `Profile state document parts are invalid: ${domain}`,
      domain
    )
  }
  if (hashProfileStatePayload(payload) !== meta.contentHash) {
    throw new ProfileStateDocumentCorruptionError(
      `Profile state document parts hash mismatch: ${domain}`,
      domain
    )
  }
  return {
    domain,
    payload,
    domainVersion: meta.domainVersion,
    revision: meta.revision,
    updatedAt: meta.updatedAt,
    contentHash: meta.contentHash
  }
}

function* readParts(rows: Iterable<unknown>, domain: string): Generator<ProfileStateDocumentPart> {
  for (const row of rows) {
    if (
      !isPlainRecord(row) ||
      typeof row.part_key !== 'string' ||
      typeof row.payload !== 'string' ||
      row.content_hash !== hashProfileStatePayload(row.payload)
    ) {
      throw new ProfileStateDocumentCorruptionError(
        `Profile state document part is invalid: ${domain}`,
        domain
      )
    }
    yield { key: row.part_key, payload: row.payload }
  }
}

export type SplitDomainWriteState =
  | { kind: 'unsplit' }
  | { kind: 'parts'; legacyRevision: number; contentHash: string; revision: number }

/** Lets the writer compare by hash without reading or re-validating a stale legacy payload. */
export function readSplitDomainWriteState(
  db: Database.Database,
  domain: string
): SplitDomainWriteState {
  if (!isProfileStateSplitDomain(domain)) {
    return { kind: 'unsplit' }
  }
  const legacyRevision = readLegacyRevision(db, domain)
  const meta = authoritativeMeta(db, domain, legacyRevision)
  return meta && legacyRevision !== null
    ? { kind: 'parts', legacyRevision, contentHash: meta.contentHash, revision: meta.revision }
    : { kind: 'unsplit' }
}

export function deleteProfileStateDomainParts(db: Database.Database, domain: string): void {
  if (!hasProfileStateDocumentPartsTables(db)) {
    return
  }
  db.prepare(`DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} WHERE domain = ?`).run(domain)
  db.prepare(`DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE} WHERE domain = ?`).run(domain)
}

export function clearProfileStateDocumentParts(db: Database.Database): void {
  if (!hasProfileStateDocumentPartsTables(db)) {
    return
  }
  db.exec(`DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE};
    DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE};`)
}

/** A stored part row as last committed. */
export type StoredPartRow = { ordinal: number; hash: string }

export type HashedProfileStatePart = ProfileStateDocumentPart & {
  hash: string
  readonly path?: readonly string[]
}

/** What a split write stored, so the writer can patch it next without reading it back. */
export type StoredProfileStateDomainParts = {
  parts: readonly HashedProfileStatePart[]
  rows: Map<string, StoredPartRow>
}

/**
 * Write only the parts whose content or position changed. Returns undefined when the payload
 * cannot be split losslessly; the caller then stores it as an ordinary legacy row.
 */
export function writeProfileStateDomainParts(
  db: Database.Database,
  args: {
    domain: string
    payloadHash: string
    domainVersion: number
    revision: number
    updatedAt: number
    /** Legacy row revision after this write; parts stay authoritative only while it matches. */
    legacyRevision: number
  } & (
    | { payload: string; value?: unknown; diffExisting: boolean }
    | {
        hashedParts: readonly HashedProfileStatePart[]
        storedRows: ReadonlyMap<string, StoredPartRow>
      }
  )
): StoredProfileStateDomainParts | undefined {
  const depth = hasProfileStateDocumentPartsTables(db)
    ? PROFILE_STATE_SPLIT_DOMAIN_DEPTHS.get(args.domain)
    : undefined
  if (depth === undefined) {
    return undefined
  }
  let parts: readonly HashedProfileStatePart[]
  let existing: ReadonlyMap<string, StoredPartRow>
  if ('hashedParts' in args) {
    parts = args.hashedParts
    existing = args.storedRows
  } else {
    const split = splitProfileStateDomainPathParts(
      args.value === undefined ? JSON.parse(args.payload) : args.value,
      depth
    )
    // Non-canonical JSON (whitespace, escapes) would not round-trip byte-for-byte.
    if (!matchesProfileStateDomainPayload(split, args.payload)) {
      deleteProfileStateDomainParts(db, args.domain)
      return undefined
    }
    parts = split.map((part) => ({ ...part, hash: hashProfileStatePayload(part.payload) }))
    const read = new Map<string, StoredPartRow>()
    if (args.diffExisting) {
      for (const row of db
        .prepare(
          `SELECT part_key, ordinal, content_hash FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} WHERE domain = ?`
        )
        .iterate(args.domain)) {
        if (isPlainRecord(row) && typeof row.part_key === 'string') {
          read.set(row.part_key, { ordinal: Number(row.ordinal), hash: String(row.content_hash) })
        }
      }
    } else {
      db.prepare(`DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} WHERE domain = ?`).run(
        args.domain
      )
    }
    existing = read
  }
  const ordinals = assignProfileStatePartOrdinals(
    parts.map(({ key }) => key),
    new Map([...existing].map(([key, { ordinal }]) => [key, ordinal]))
  )
  const insert = db.prepare(
    `INSERT INTO ${PROFILE_STATE_DOCUMENT_PARTS_TABLE}
     (domain, part_key, ordinal, payload, content_hash) VALUES (?, ?, ?, ?, ?)`
  )
  const updatePayload = db.prepare(
    `UPDATE ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} SET ordinal = ?, payload = ?, content_hash = ?
     WHERE domain = ? AND part_key = ?`
  )
  const updateOrdinal = db.prepare(
    `UPDATE ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} SET ordinal = ? WHERE domain = ? AND part_key = ?`
  )
  const remove = db.prepare(
    `DELETE FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE} WHERE domain = ? AND part_key = ?`
  )
  const rows = new Map<string, StoredPartRow>()
  parts.forEach((part, index) => {
    const ordinal = ordinals[index]!
    const previous = existing.get(part.key)
    if (!previous) {
      insert.run(args.domain, part.key, ordinal, part.payload, part.hash)
    } else if (previous.hash !== part.hash) {
      updatePayload.run(ordinal, part.payload, part.hash, args.domain, part.key)
    } else if (previous.ordinal !== ordinal) {
      updateOrdinal.run(ordinal, args.domain, part.key)
    }
    rows.set(part.key, { ordinal, hash: part.hash })
  })
  for (const key of existing.keys()) {
    if (!rows.has(key)) {
      remove.run(args.domain, key)
    }
  }
  db.prepare(UPSERT_PROFILE_STATE_PARTS_META_SQL).run(
    args.domain,
    args.domainVersion,
    args.revision,
    args.updatedAt,
    args.payloadHash,
    args.legacyRevision
  )
  return { parts, rows }
}
