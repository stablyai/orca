import { withProfileStateReadSnapshot } from '../database/profile-state-read-snapshot'
import {
  assertProfileStateDocumentRevision,
  readProfileStateRevision
} from '../database/profile-state-revision'
import '../automation-runs/profile-state-automation-runs'
import { readProfileStateAutomationRunsDocument } from '../automation-runs/profile-state-automation-runs-reader'
import {
  AUTOMATION_RUNS_ABSENT,
  AUTOMATION_RUNS_DOCUMENT,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE
} from '../automation-runs/profile-state-automation-runs-model'
import { openProfileStateDatabaseReadOnly } from '../database/profile-state-database'
import {
  PROFILE_STATE_DOCUMENT_ROW_COLUMNS,
  readProfileStateDocumentRow
} from '../document-parts/profile-state-document-parts-reader'
import type { ProfileStateParsedDocument } from './profile-state-document-validation'

export type ProfileStateDomainReadResult =
  | { kind: 'value'; value: unknown }
  | { kind: 'missing' }
  | { kind: 'unreadable'; error: unknown }

export type ProfileStateDomainsReadResult =
  | {
      kind: 'values'
      revision: number
      values: ReadonlyMap<string, unknown>
      /** Up to `storedDomainLimit` saved domain names, when requested. */
      storedDomains?: readonly string[]
    }
  | { kind: 'unreadable'; error: unknown }

export type ProfileStateDomainsReadOptions = {
  /** Also list this many saved domain names under the same snapshot, without reading payloads. */
  storedDomainLimit?: number
}

/** Read without creating/migrating storage; invalid rows fail closed so pruning cannot discard state. */
export function readProfileStateDomain(
  databasePath: string,
  profileId: string,
  domain: string
): ProfileStateDomainReadResult {
  const result = readProfileStateDomains(databasePath, profileId, [domain])
  if (result.kind === 'unreadable') {
    return result
  }
  if (!result.values.has(domain)) {
    return { kind: 'missing' }
  }
  return { kind: 'value', value: result.values.get(domain) }
}

/** Read selected domains and their fence under one snapshot. */
export function readProfileStateDomains(
  databasePath: string,
  profileId: string,
  domains: readonly string[]
): ProfileStateDomainsReadResult {
  let opened: ReturnType<typeof openProfileStateDatabaseReadOnly> | undefined
  try {
    opened = openProfileStateDatabaseReadOnly(databasePath, profileId)
    return readProfileStateDomainsWithRevisionFromDatabase(opened.db, domains)
  } catch (error) {
    return { kind: 'unreadable', error }
  } finally {
    opened?.db.close()
  }
}

/** Preserve caller ownership of the database handle. */
export function readProfileStateDomainsWithRevisionFromDatabase(
  db: Parameters<typeof readProfileStateRevision>[0],
  domains: readonly string[],
  options: ProfileStateDomainsReadOptions = {}
): ProfileStateDomainsReadResult {
  const wanted = new Set(domains)
  const values = new Map<string, unknown>()
  try {
    return withProfileStateReadSnapshot(db, () => {
      const revision = readProfileStateRevision(db)
      const storedDomains =
        options.storedDomainLimit === undefined
          ? undefined
          : db
              .prepare(
                // Match the whole-profile reader: normalized metadata decides whether automation
                // runs are saved, so their placeholder document row only counts in document storage.
                `SELECT domain FROM profile_state_documents
                 WHERE domain <> ? OR NOT EXISTS (
                   SELECT 1 FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}
                   WHERE domain = ? AND presence <> ?
                 )
                 UNION
                 SELECT domain FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}
                 WHERE presence NOT IN (?, ?)
                 LIMIT ?`
              )
              .all(
                AUTOMATION_RUNS_DOMAIN,
                AUTOMATION_RUNS_DOMAIN,
                AUTOMATION_RUNS_DOCUMENT,
                AUTOMATION_RUNS_DOCUMENT,
                AUTOMATION_RUNS_ABSENT,
                options.storedDomainLimit
              )
              .map((row) => String(row.domain))
      if (wanted.size === 0) {
        return { kind: 'values', revision, values, storedDomains }
      }

      const normalized = wanted.has('automationRuns')
        ? readProfileStateAutomationRunsDocument(db, revision, 'parsed')
        : undefined
      const legacyDomains = [...wanted].filter(
        (domain) => domain !== 'automationRuns' || normalized === undefined
      )
      for (const document of readSelectedDocuments(db, legacyDomains)) {
        assertProfileStateDocumentRevision(document.revision, revision, document.domain)
        values.set(document.domain, document.value)
      }
      if (normalized !== undefined && normalized !== null) {
        values.set(normalized.domain, normalized.value)
      }
      return { kind: 'values', revision, values, storedDomains }
    })
  } catch (error) {
    return { kind: 'unreadable', error }
  }
}

function readSelectedDocuments(
  db: Parameters<typeof readProfileStateRevision>[0],
  domains: readonly string[]
): readonly ProfileStateParsedDocument[] {
  if (domains.length === 0) {
    return []
  }
  const placeholders = domains.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT ${PROFILE_STATE_DOCUMENT_ROW_COLUMNS}
       FROM profile_state_documents
       WHERE domain IN (${placeholders})
       ORDER BY rowid`
    )
    .iterate(...domains)
  return Array.from(rows, (row) => {
    const { payload: _payload, ...document } = readProfileStateDocumentRow(db, row, true)
    return { ...document, value: document.value }
  })
}
