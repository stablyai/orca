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
  type ParsedAutomationRunsReplacement,
  type ProfileStateAutomationRunsPatch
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
import type {
  CommittedAutomationRunsCheckpoints,
  PreparedAutomationRunsPatch
} from './profile-state-automation-runs-patch-apply'
import type { ProfileStateDomainPatching } from '../documents/profile-state-split-domain-writes'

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

export function admitProfileStateAutomationRunsTransaction(
  db: Database.Database,
  transaction: {
    automationRunsPatch?: ProfileStateAutomationRunsPatch
    automationRunsAfter?: readonly unknown[]
    patching?: ProfileStateDomainPatching
  },
  domainVersion: number,
  now: () => number,
  actualRevision: number,
  admit: (mutation: PreparedProfileStateMutation) => void,
  updates: PreparedProfileStateMutation[]
): void {
  let preparation: AutomationRunsWritePreparation | undefined
  if (transaction.automationRunsPatch !== undefined) {
    if (!transaction.patching) {
      throw new Error('Profile state patches can only be applied by the writer')
    }
    const patch = transaction.patching.prepareAutomationRunsPatch(
      db,
      transaction.automationRunsPatch,
      domainVersion,
      now,
      actualRevision
    )
    if (patch.changed) {
      preparation = patch
    }
  } else if (transaction.automationRunsAfter !== undefined) {
    const incoming = parseAutomationRunValues(transaction.automationRunsAfter)
    if (incoming === undefined) {
      // Histories per-run rows can't hold (e.g. duplicate run ids) save as one replacement row.
      admit(
        prepareProfileStateDomainMutation({
          domain: AUTOMATION_RUNS_DOMAIN,
          payload: JSON.stringify(transaction.automationRunsAfter),
          domainVersion
        })
      )
      return
    }
    const current = readCurrentAutomationRunsState(db, actualRevision)
    if (current.presence !== incoming.presence || current.contentHash !== incoming.contentHash) {
      preparation = { changed: true, incoming, domainVersion, now }
    }
  }
  if (preparation) {
    updates.push({
      domain: AUTOMATION_RUNS_DOMAIN,
      payload: null,
      domainVersion,
      payloadHash: null,
      automationRuns: preparation
    })
  }
}

export function applyProfileStateAutomationRuns(
  db: Database.Database,
  preparation: AutomationRunsWritePreparation,
  nextRevision: number,
  patching?: ProfileStateDomainPatching
): CommittedAutomationRunsCheckpoints | undefined {
  const now = resolveAutomationRunsTimestamp(preparation.now ?? Date.now)
  if (preparation.kind === 'patch') {
    if (!patching) {
      throw new Error('Profile state patches can only be applied by the writer')
    }
    return patching.applyAutomationRunsPatch(db, preparation, nextRevision, now)
  }
  patching?.forgetAutomationRunsCheckpoints(db)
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
