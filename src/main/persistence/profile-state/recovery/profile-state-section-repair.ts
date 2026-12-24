import { existsSync, readFileSync } from 'node:fs'
import { readProfileStateSplitDocumentForRow } from '../document-parts/profile-state-document-parts-reader'
import type Database from '../../../sqlite/sync-database'
import {
  ProfileStateRecoveryCommandError,
  profileStateRepairSectionApproval,
  type ProfileStateRecoveryRepairSection
} from '../../../../shared/orca-profiles/profile-state-recovery-command'
import type { ProfileStateMaintenance } from '../access/profile-state-access'
import { profileHasPendingProjectMove } from '../../../orca-profiles/project-transfer/profile-project-move-record'
import '../automation-runs/profile-state-automation-runs'
import { readProfileStateAutomationRunsDocument } from '../automation-runs/profile-state-automation-runs-reader'
import { profileStateDatabaseBackups } from '../backup/profile-state-backup-path'
import {
  openProfileStateDatabaseReadOnly,
  openWritableProfileStateDatabase
} from '../database/profile-state-database'
import { quarantineProfileStateDatabase } from './profile-state-database-quarantine'
import { importProfileStateJson } from '../documents/profile-state-documents'
import {
  ProfileStateDocumentCorruptionError,
  validateProfileStateDocumentRow,
  type ProfileStateParsedDocument
} from '../documents/profile-state-document-validation'
import { readProfileStateDomainsWithRevisionFromDatabase } from '../documents/profile-state-domain-reader'
import { withProfileStateReadSnapshot } from '../database/profile-state-read-snapshot'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import {
  assertProfileStateRepairRevision,
  readProfileStateRevision
} from '../database/profile-state-revision'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { errorMessage } from '../../../../shared/errors/error-message'

export type ProfileStateRepairSection = ProfileStateRecoveryRepairSection & {
  backupCreatedAtMs?: number
}

export type ProfileStateSectionRepairPlan = {
  profileId: string
  revision: number
  sections: readonly ProfileStateRepairSection[]
  /** Intact live sections plus repaired backup values. */
  repairedState: Record<string, unknown>
}

type ProfileStateLocation = { databaseFile: string; profileId: string; userDataPath?: string }

export type ProfileStateSectionRepairResult = {
  revision: number
  quarantineDirectory: string
  sections: readonly ProfileStateRepairSection[]
}

/** Preserve intact sections; refuse if damage or backups changed after user approval. */
export function repairProfileStateSections(options: {
  maintenance: ProfileStateMaintenance
  location: ProfileStateLocation & { dataFile: string }
  approved?: readonly ProfileStateRecoveryRepairSection[]
  beforeRepair: () => void
}): ProfileStateSectionRepairResult {
  const { location } = options
  options.maintenance.assertProfile(location.profileId, location.dataFile, location.databaseFile)
  let plan: ProfileStateSectionRepairPlan | undefined
  let reason = 'no damaged sections were found'
  try {
    plan = planProfileStateSectionRepair(location)
  } catch (error) {
    reason = errorMessage(error)
  }
  if (plan === undefined) {
    throw new ProfileStateRecoveryCommandError(
      'runtime_error',
      `Orca can't repair this profile one section at a time (${reason}). Nothing was changed. Run \`orca profile state exports\` and restore a whole backup with \`orca profile state rollback --backup <id>\`.`
    )
  }
  if (options.approved !== undefined && !sameSections(options.approved, plan.sections)) {
    throw new ProfileStateRecoveryCommandError(
      'runtime_error',
      'The damaged sections or their backups changed since you chose to repair. Nothing was changed.'
    )
  }
  // Preserve damaged bytes before repair or refuse without changing them.
  const quarantine = quarantineProfileStateDatabase(
    location.databaseFile,
    location.profileId,
    undefined,
    'profile-state-repair-damaged-sections'
  )
  options.beforeRepair()
  const opened = openWritableProfileStateDatabase(location.databaseFile, location.profileId)
  let revision: number
  try {
    revision = importProfileStateJson(opened.db, JSON.stringify(plan.repairedState), {
      expectedRevision: plan.revision
    })
  } finally {
    opened.db.close()
  }
  assertProfileOpens(location, quarantine.directory)
  return { revision, quarantineDirectory: quarantine.directory, sections: plan.sections }
}

/** Confirm repaired state passes the ordinary startup read. */
function assertProfileOpens(
  location: ProfileStateLocation & { dataFile: string },
  quarantineDirectory: string
): void {
  const authority = new ProfileStateSqliteAuthority(location.databaseFile, location.profileId)
  try {
    const opened = existsSync(location.dataFile)
      ? authority.readAcceptedState(readFileSync(location.dataFile, 'utf8'))
      : authority.readInitialState()
    if (opened === undefined) {
      throw new Error('the retained JSON copy no longer matches')
    }
  } catch (error) {
    throw new ProfileStateRecoveryCommandError(
      'runtime_error',
      `Orca replaced the damaged sections, but the profile still can't be opened (${errorMessage(error)}). The profile as it was before the repair is kept in ${quarantineDirectory}.`
    )
  } finally {
    authority.close()
  }
}

function sameSections(
  approved: readonly ProfileStateRecoveryRepairSection[],
  planned: readonly ProfileStateRepairSection[]
): boolean {
  const key = (sections: readonly ProfileStateRecoveryRepairSection[]): string =>
    JSON.stringify(
      sections.map((section) => JSON.stringify(profileStateRepairSectionApproval(section))).sort()
    )
  return key(approved) === key(planned)
}

/** Undefined means damage is not section-confined; database/schema/revision failures throw. */
export function planProfileStateSectionRepair(
  location: ProfileStateLocation
): ProfileStateSectionRepairPlan | undefined {
  if (
    location.userDataPath === undefined ||
    profileHasPendingProjectMove(location.profileId, location.userDataPath)
  ) {
    return undefined
  }
  const opened = openProfileStateDatabaseReadOnly(location.databaseFile, location.profileId)
  let scan: SectionScan | undefined
  try {
    scan = withProfileStateReadSnapshot(opened.db, () => scanProfileStateSections(opened.db))
  } finally {
    opened.db.close()
  }
  if (scan === undefined || scan.damaged.size === 0) {
    return undefined
  }
  const repairedState = scan.intact
  const backups = profileStateDatabaseBackups(location.databaseFile)
  const resolved = new Map<string, ProfileStateRepairSection>()
  if (scan.currentHistory) {
    resolved.set('automationRuns', { domain: 'automationRuns', source: 'current' })
  }
  for (const backup of backups) {
    const pending = [...scan.damaged].filter((domain) => !resolved.has(domain))
    if (pending.length === 0) {
      break
    }
    let candidate: ReturnType<typeof openProfileStateDatabaseReadOnly>
    try {
      candidate = openProfileStateDatabaseReadOnly(backup.path, location.profileId)
    } catch {
      continue
    }
    try {
      for (const domain of pending) {
        const read = readProfileStateDomainsWithRevisionFromDatabase(candidate.db, [domain])
        if (read.kind === 'unreadable') {
          continue
        }
        if (read.values.has(domain)) {
          repairedState.set(domain, read.values.get(domain))
        }
        resolved.set(domain, {
          domain,
          backupId: backup.id,
          backupCreatedAtMs: backup.createdAtMs
        })
      }
    } finally {
      candidate.db.close()
    }
  }
  const sections = [...scan.damaged].map(
    (domain) => resolved.get(domain) ?? { domain, backupId: null }
  )
  return {
    profileId: location.profileId,
    revision: scan.revision,
    sections,
    repairedState: Object.fromEntries(repairedState)
  }
}

type SectionScan = {
  revision: number
  intact: Map<string, unknown>
  damaged: Set<string>
  currentHistory: boolean
}

function scanProfileStateSections(db: Database.Database): SectionScan | undefined {
  const revision = readProfileStateRevision(db)
  // Revision zero cannot distinguish a corrupt row from a corrupt counter.
  if (revision === 0) {
    return undefined
  }
  assertProfileStateRepairRevision(db, revision)
  const intact = new Map<string, unknown>()
  const damaged = new Set<string>()
  // Undefined selects document history; null means absent or damaged.
  let normalizedRuns: ProfileStateParsedDocument | null | undefined
  try {
    normalizedRuns = readProfileStateAutomationRunsDocument(db, revision, 'parsed')
  } catch (error) {
    if (!(error instanceof ProfileStateDocumentCorruptionError)) {
      throw error
    }
    damaged.add('automationRuns')
    normalizedRuns = null
  }
  const normalizedHistoryIntact = normalizedRuns !== undefined && !damaged.has('automationRuns')
  const rows = db
    .prepare(
      `SELECT domain, payload, domain_version, revision, updated_at, content_hash
       FROM profile_state_documents ORDER BY rowid`
    )
    .iterate()
  for (const row of rows) {
    const domain = isPlainRecord(row) && typeof row.domain === 'string' ? row.domain : undefined
    let document: ReturnType<typeof validateProfileStateDocumentRow>
    try {
      document =
        readProfileStateSplitDocumentForRow(db, row, true) ??
        validateProfileStateDocumentRow(row, { retainParsedValue: true })
    } catch (error) {
      if (!(error instanceof ProfileStateDocumentCorruptionError) || domain === undefined) {
        throw error
      }
      damaged.add(domain)
      continue
    }
    if (document.domain === 'automationRuns' && normalizedRuns !== undefined) {
      // Normalized history owns the data; its document must remain a null placeholder.
      if (document.payload !== 'null') {
        damaged.add('automationRuns')
      }
      continue
    }
    intact.set(document.domain, document.value)
  }
  if (normalizedRuns && normalizedHistoryIntact) {
    intact.set('automationRuns', normalizedRuns.value)
  }
  return {
    revision,
    intact,
    damaged,
    currentHistory: normalizedHistoryIntact && damaged.has('automationRuns')
  }
}
