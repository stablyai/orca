import type Database from '../../../sqlite/sync-database'
import {
  prepareProfileStateDomainMutation,
  type PreparedProfileStateMutation
} from '../documents/profile-state-domain-write-validation'
import {
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE,
  type AutomationRunIdentity,
  type ParsedAutomationRunsReplacement
} from './profile-state-automation-runs-model'
import {
  parseAutomationRunValues,
  parseAutomationRunsReplacement,
  parseAutomationRunsValue
} from './profile-state-automation-runs-payload'
import { parseAutomationRunIdentity } from './profile-state-automation-runs-validation'
import {
  readCurrentAutomationRunsState,
  compactAutomationRunsDocument
} from './profile-state-automation-runs-storage'
import {
  applyProfileStateAutomationRunsPatch,
  forgetCommittedAutomationRunsCheckpoints,
  prepareProfileStateAutomationRunsPatch,
  type CommittedAutomationRunsCheckpoints,
  type PreparedAutomationRunsPatch
} from './profile-state-automation-runs-patch'
import type { ProfileStateAutomationRunsPatch } from './profile-state-automation-runs-model'

export type AutomationRunsReplacementPreparation = {
  kind?: 'replacement'
  changed: boolean
  incoming: ParsedAutomationRunsReplacement
  domainVersion: number
  now?: () => number
}

export type AutomationRunsWritePreparation =
  | AutomationRunsReplacementPreparation
  | PreparedAutomationRunsPatch

export function rebuildProfileStateAutomationRunsProjection(
  db: Database.Database,
  payload: string,
  domainVersion: number,
  updatedAt: number,
  revision: number
): boolean {
  const incoming = parseAutomationRunsReplacement(payload)
  if (incoming === undefined) {
    return false
  }
  forgetCommittedAutomationRunsCheckpoints(db)
  const now = resolveAutomationRunsTimestamp(() => updatedAt)
  applyIncomingAutomationRuns(db, incoming, domainVersion, now, revision)
  return true
}

export function prepareProfileStateAutomationRunsReplacement(
  db: Database.Database,
  replacement: PreparedProfileStateMutation,
  actualRevision: number
): AutomationRunsWritePreparation | undefined {
  const current = readCurrentAutomationRunsState(db, actualRevision)
  const incoming = parseAutomationRunsValue(replacement.automationRunsValue)
  if (incoming === undefined) {
    return undefined
  }
  return {
    changed: current.presence !== incoming.presence || current.contentHash !== incoming.contentHash,
    incoming,
    domainVersion: replacement.domainVersion,
    now: replacement.now
  }
}

export function prepareProfileStateAutomationRunsDelta(
  db: Database.Database,
  after: readonly unknown[],
  domainVersion: number,
  now: () => number,
  actualRevision: number
): AutomationRunsWritePreparation | undefined {
  const incoming = parseAutomationRunValues(after)
  if (incoming === undefined) {
    return undefined
  }
  const current = readCurrentAutomationRunsState(db, actualRevision)
  return {
    changed: current.presence !== incoming.presence || current.contentHash !== incoming.contentHash,
    incoming,
    domainVersion,
    now
  }
}

export function prepareProfileStateAutomationRunsTransaction(
  db: Database.Database,
  transaction: {
    automationRunsPatch?: ProfileStateAutomationRunsPatch
    automationRunsAfter?: readonly unknown[]
  },
  domainVersion: number,
  now: () => number,
  actualRevision: number
):
  | { kind: 'none' }
  | { kind: 'fallback'; payload: string }
  | { kind: 'prepared'; preparation: AutomationRunsWritePreparation } {
  if (transaction.automationRunsPatch !== undefined) {
    const patch = prepareProfileStateAutomationRunsPatch(
      db,
      transaction.automationRunsPatch,
      domainVersion,
      now,
      actualRevision
    )
    return patch.changed ? { kind: 'prepared', preparation: patch } : { kind: 'none' }
  }
  if (transaction.automationRunsAfter !== undefined) {
    const delta = prepareProfileStateAutomationRunsDelta(
      db,
      transaction.automationRunsAfter,
      domainVersion,
      now,
      actualRevision
    )
    if (delta === undefined) {
      return { kind: 'fallback', payload: JSON.stringify(transaction.automationRunsAfter) }
    }
    return delta.changed ? { kind: 'prepared', preparation: delta } : { kind: 'none' }
  }
  return { kind: 'none' }
}

export function admitProfileStateAutomationRunsTransaction(
  db: Database.Database,
  transaction: {
    automationRunsPatch?: ProfileStateAutomationRunsPatch
    automationRunsAfter?: readonly unknown[]
  },
  domainVersion: number,
  now: () => number,
  actualRevision: number,
  admit: (mutation: PreparedProfileStateMutation) => void,
  updates: PreparedProfileStateMutation[]
): void {
  const runsChange = prepareProfileStateAutomationRunsTransaction(
    db,
    transaction,
    domainVersion,
    now,
    actualRevision
  )
  if (runsChange.kind === 'fallback') {
    // Histories per-run rows can't hold (e.g. duplicate run ids) save as one replacement row.
    admit(
      prepareProfileStateDomainMutation({
        domain: AUTOMATION_RUNS_DOMAIN,
        payload: runsChange.payload,
        domainVersion
      })
    )
  } else if (runsChange.kind === 'prepared') {
    updates.push({
      domain: AUTOMATION_RUNS_DOMAIN,
      payload: null,
      domainVersion,
      payloadHash: null,
      automationRuns: runsChange.preparation
    })
  }
}

export function applyProfileStateAutomationRuns(
  db: Database.Database,
  preparation: AutomationRunsWritePreparation,
  nextRevision: number
): CommittedAutomationRunsCheckpoints | undefined {
  const now = resolveAutomationRunsTimestamp(preparation.now ?? Date.now)
  if (preparation.kind === 'patch') {
    return applyProfileStateAutomationRunsPatch(db, preparation, nextRevision, now)
  }
  forgetCommittedAutomationRunsCheckpoints(db)
  applyIncomingAutomationRuns(
    db,
    preparation.incoming,
    preparation.domainVersion,
    now,
    nextRevision
  )
  return undefined
}

function applyIncomingAutomationRuns(
  db: Database.Database,
  incoming: ParsedAutomationRunsReplacement,
  domainVersion: number,
  now: number,
  nextRevision: number
): void {
  const existingRows = new Map<string, AutomationRunIdentity>()
  for (const row of db
    .prepare(`SELECT run_id, ordinal, content_hash FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}`)
    .all()) {
    const parsed = parseAutomationRunIdentity(row)
    existingRows.set(parsed.id, parsed)
  }

  const upsert = db.prepare(
    `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
     (run_id, ordinal, payload, content_hash, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET ordinal = excluded.ordinal,
     payload = excluded.payload, content_hash = excluded.content_hash,
     revision = excluded.revision, updated_at = excluded.updated_at`
  )
  if (incoming.presence === AUTOMATION_RUNS_ARRAY) {
    for (const run of incoming.runs) {
      const existing = existingRows.get(run.id)
      existingRows.delete(run.id)
      if (existing?.ordinal === run.ordinal && existing.contentHash === run.contentHash) {
        continue
      }
      upsert.run(run.id, run.ordinal, run.payload, run.contentHash, nextRevision, now)
    }
  }
  const remove = db.prepare(`DELETE FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE run_id = ?`)
  for (const id of existingRows.keys()) {
    remove.run(id)
  }

  db.prepare(
    `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}
     (domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(domain) DO UPDATE SET presence = excluded.presence,
     domain_version = excluded.domain_version, revision = excluded.revision,
     updated_at = excluded.updated_at, content_hash = excluded.content_hash`
  ).run(
    AUTOMATION_RUNS_DOMAIN,
    incoming.presence,
    domainVersion,
    nextRevision,
    now,
    incoming.contentHash
  )
  compactAutomationRunsDocument(db)
}

function resolveAutomationRunsTimestamp(nowFactory: () => number): number {
  const now = nowFactory()
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error('Profile state domain update timestamp is invalid: automationRuns')
  }
  return now
}
