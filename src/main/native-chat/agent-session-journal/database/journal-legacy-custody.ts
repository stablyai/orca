import { lstatSync } from 'node:fs'
import Database from '../../../sqlite/sync-database'
import { journalPragmaNumber } from './journal-database'
import { JOURNAL_DB_SCHEMA_VERSION } from './journal-database-schema'
import { captureJournalLegacySourceReceipt } from './journal-legacy-source-capture'

export type JournalUploadCustody = 'unclaimed' | 'protected' | 'unknown'

type Anchor = { kind: 'absent' } | { kind: 'present'; receipt: string } | { kind: 'unknown' }
const UNKNOWN = { kind: 'unknown' } as const
const CLAIMS = 'agent_session_attachment_claims'

/** A missing original with a companion left behind may still hold an older Orca's writes. */
function journalLegacySourceAbsent(sourcePath: string): boolean {
  return ['', '-wal', '-journal'].every((suffix) => definitivelyAbsent(`${sourcePath}${suffix}`))
}

export function observeJournalLegacyCustody(sourcePath: string): Anchor {
  const receipt = captureJournalLegacySourceReceipt(sourcePath)
  if (receipt.disposition === 'copied-source' && definitivelyAbsent(`${sourcePath}-journal`)) {
    return { kind: 'present', receipt: JSON.stringify(receipt) }
  }
  return receipt.disposition === 'no-source-at-initialization' &&
    journalLegacySourceAbsent(sourcePath)
    ? { kind: 'absent' }
    : UNKNOWN
}

function sameAnchor(anchor: Anchor, current: Anchor): boolean {
  return anchor.kind === 'present'
    ? current.kind === 'present' && anchor.receipt === current.receipt
    : anchor.kind === 'absent' && current.kind === 'absent'
}

/** The worker owns the anchor for its open, and the read-only connection only for a sweep pass. */
export class JournalLegacyCustody {
  private source: Database.Database | undefined
  // Null means the active pass proved that the source has no claims.
  private fromClaims: string | null | undefined

  constructor(
    private readonly sourcePath: string,
    beforeInitialization: Anchor
  ) {
    const anchor = observeJournalLegacyCustody(sourcePath)
    this.anchor = sameAnchor(beforeInitialization, anchor) ? anchor : UNKNOWN
  }

  private anchor: Anchor

  startPass(): boolean {
    this.endPass()
    if (!this.unchanged()) {
      return false
    }
    try {
      if (this.anchor.kind === 'absent') {
        this.fromClaims = null
      } else {
        this.source = new Database(this.sourcePath, {
          readonly: true,
          fileMustExist: true,
          timeout: 0
        })
        this.source.pragma('temp_store = MEMORY')
        this.fromClaims = claimsSource(this.source)
      }
      return this.known()
    } catch {
      this.endPass(true)
      return false
    }
  }

  endPass(unknown = false): void {
    if (unknown) {
      this.anchor = UNKNOWN
    }
    const source = this.source
    this.source = undefined
    this.fromClaims = undefined
    try {
      source?.close()
    } catch {
      this.anchor = UNKNOWN
    }
  }

  known(): boolean {
    if (this.fromClaims === undefined) {
      this.endPass(true)
      return false
    }
    return this.unchanged()
  }

  lookup(uploadId: string, sessionId?: string): JournalUploadCustody {
    if (!this.known()) {
      return 'unknown'
    }
    if (this.fromClaims === null) {
      return 'unclaimed'
    }
    try {
      const source = this.source!
      const where = 'WHERE upload_id IN (?1, lower(?1))'
      const claim =
        sessionId === undefined
          ? source.prepare(`SELECT 1 ${this.fromClaims} ${where} LIMIT 1`).get(uploadId)
          : source
              .prepare(`SELECT 1 ${this.fromClaims} ${where} AND session_id = ?2 LIMIT 1`)
              .get(uploadId, sessionId)
      return this.unchanged() ? (claim === undefined ? 'unclaimed' : 'protected') : 'unknown'
    } catch {
      this.endPass(true)
      return 'unknown'
    }
  }

  private unchanged(): boolean {
    if (this.anchor.kind === 'unknown') {
      return false
    }
    if (sameAnchor(this.anchor, observeJournalLegacyCustody(this.sourcePath))) {
      return true
    }
    this.endPass(true)
    return false
  }
}

function claimsSource(source: Database.Database): string | null {
  const version = journalPragmaNumber(source, 'main.user_version')
  if (version === 3 && provenV3(source)) {
    return null
  }
  if (
    version !== JOURNAL_DB_SCHEMA_VERSION ||
    !source.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(CLAIMS)
  ) {
    throw new Error('unknown legacy journal claims schema')
  }

  const columns = source.prepare(`PRAGMA main.table_xinfo(${CLAIMS})`).all()
  const expected = { upload_id: 'TEXT', session_id: 'TEXT', claimed_at: 'INTEGER' }
  if (
    columns.length !== Object.keys(expected).length ||
    !Object.entries(expected).every(([name, type]) =>
      columns.some((column) => column.name === name && column.type === type && column.hidden === 0)
    )
  ) {
    throw new Error('unexpected legacy journal claims columns')
  }

  for (const { name, partial } of source.prepare(`PRAGMA main.index_list(${CLAIMS})`).all()) {
    if (typeof name !== 'string' || partial !== 0) {
      continue
    }
    const index = source
      .prepare("SELECT name FROM pragma_index_info(?, 'main') ORDER BY seqno")
      .all(name)
    if (index[0]?.name !== 'upload_id' || index[1]?.name !== 'session_id') {
      continue
    }
    const from = `FROM main.${CLAIMS} INDEXED BY "${name.replaceAll('"', '""')}"`
    const uploadPlan = String(
      source
        .prepare(`EXPLAIN QUERY PLAN SELECT 1 ${from} WHERE upload_id IN (?1, lower(?1)) LIMIT 1`)
        .get('')?.detail
    )
    const pairPlan = String(
      source
        .prepare(
          `EXPLAIN QUERY PLAN SELECT 1 ${from} WHERE upload_id IN (?1, lower(?1)) AND session_id = ?2 LIMIT 1`
        )
        .get('', '')?.detail
    )
    if (
      uploadPlan.startsWith('SEARCH ') &&
      pairPlan.startsWith('SEARCH ') &&
      pairPlan.includes('upload_id=? AND session_id=?')
    ) {
      return from
    }
  }
  throw new Error('missing legacy journal claims index')
}

function provenV3(source: Database.Database): boolean {
  const tables = source
    .prepare(`SELECT name FROM main.sqlite_schema
    WHERE type='table' AND name NOT GLOB 'sqlite_*'`)
    .all()
  const frozen = new Set([
    'journal_rows',
    'journal_sessions',
    'journal_repairs',
    'journal_imports',
    'journal_set_aside',
    'queued_messages',
    'queued_message_pauses'
  ])
  return (
    tables.some(({ name }) => name === 'journal_rows') &&
    tables.some(({ name }) => name === 'journal_sessions') &&
    tables.every(({ name }) => typeof name === 'string' && frozen.has(name))
  )
}

function definitivelyAbsent(path: string): boolean {
  try {
    lstatSync(path)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
  }
}
