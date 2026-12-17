// Claim writes and sweep marks share the journal transaction connection so only one can win.

import { lstatSync, readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type Database from '../../sqlite/sync-database'
import type { JournalUploadCustody } from '../agent-session-journal/database/journal-legacy-custody'
import {
  AGENT_SESSION_EXPIRED_ATTACHMENTS_MAX,
  type AgentSessionExpiredAttachment
} from '../../../shared/agent-session/failures/agent-session-expired-attachments'
import {
  isAgentSessionAttachmentPartFile,
  agentSessionAttachmentReferenceNames,
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot,
  type AgentSessionAttachmentReferrer
} from './agent-session-attachment-references'

const CLAIM_SAVEPOINT = 'agent_session_attachment_claims'

/** Add tables without user_version changes so older builds stay writable; multiple chats may hold uploads. */
export function ensureAgentSessionAttachmentClaimTables(db: Database.Database): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS agent_session_attachment_claims (
  upload_id  TEXT    NOT NULL,
  session_id TEXT    NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY (upload_id, session_id)
);
CREATE TABLE IF NOT EXISTS agent_session_attachment_sweeps (
  upload_id  TEXT    NOT NULL PRIMARY KEY,
  started_at INTEGER NOT NULL
);
`)
}

export class AgentSessionAttachmentExpiredError extends Error {
  readonly expired: readonly AgentSessionExpiredAttachment[]

  constructor(expired: readonly AgentSessionExpiredAttachment[]) {
    super('A referenced chat attachment is no longer stored on this host.')
    this.name = 'AgentSessionAttachmentExpiredError'
    this.expired = expired
  }
}

export function isAgentSessionAttachmentExpiredError(
  error: unknown
): error is AgentSessionAttachmentExpiredError {
  return error instanceof AgentSessionAttachmentExpiredError
}

const holdsUpload = (entries: readonly string[]): boolean =>
  entries.some((entry) => !isAgentSessionAttachmentPartFile(entry))

function uploadIsStored(root: string, uploadId: string): boolean {
  try {
    return holdsUpload(readdirSync(join(root, uploadId)))
  } catch {
    return false
  }
}

/** Whether a claim would find the upload on disk, read without blocking the event loop. */
export async function isAgentSessionAttachmentUploadStored(
  root: string,
  uploadId: string
): Promise<boolean> {
  return holdsUpload(await readdir(join(root, uploadId)).catch(() => []))
}

function isBeingSwept(db: Database.Database, uploadId: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM agent_session_attachment_sweeps WHERE upload_id = ?')
      .get(uploadId) !== undefined
  )
}

function insertClaims(
  db: Database.Database,
  uploadIds: Iterable<string>,
  sessionId: string,
  now: number
): string[] {
  const inserted: string[] = []
  const insert = db.prepare(
    'INSERT OR IGNORE INTO agent_session_attachment_claims (upload_id, session_id, claimed_at) VALUES (?, ?, ?)'
  )
  for (const uploadId of uploadIds) {
    if (Number(insert.run(uploadId, sessionId, now).changes) > 0) {
      inserted.push(uploadId)
    }
  }
  return inserted
}

export type AgentSessionAttachmentClaim = {
  stateDirectory: string
  sessionId: string
  body: AgentSessionAttachmentReferrer
  /** New client references must exist; host carries/drafts claim best effort. */
  required: boolean
  /** Existing references remain best effort when replacing a message. */
  previous?: AgentSessionAttachmentReferrer
  now: number
}

/** Share the message transaction so missing required uploads roll back the entire send. */
export function claimAgentSessionAttachmentsInTransaction(
  db: Database.Database,
  claim: AgentSessionAttachmentClaim
): { referenced: Set<string>; inserted: string[] } {
  const root = agentSessionAttachmentStoreRoot(claim.stateDirectory)
  const uploadIds = agentSessionAttachmentReferences(root, claim.body)
  if (uploadIds.size === 0) {
    return { referenced: uploadIds, inserted: [] }
  }
  const kept = claim.previous
    ? agentSessionAttachmentReferences(root, claim.previous)
    : new Set<string>()
  const required = claim.required ? [...uploadIds].filter((id) => !kept.has(id)) : []
  const expired = required.filter(
    (uploadId) => isBeingSwept(db, uploadId) || !uploadIsStored(root, uploadId)
  )
  if (expired.length > 0) {
    throw new AgentSessionAttachmentExpiredError(
      agentSessionAttachmentReferenceNames(
        root,
        claim.body,
        expired.slice(0, AGENT_SESSION_EXPIRED_ATTACHMENTS_MAX)
      )
    )
  }
  const inserted = insertClaims(db, required, claim.sessionId, claim.now)
  const bestEffort = [...uploadIds].filter((id) => !required.includes(id))
  if (bestEffort.length === 0) {
    return { referenced: uploadIds, inserted }
  }
  db.exec(`SAVEPOINT ${CLAIM_SAVEPOINT}`)
  try {
    const acquired = insertClaims(db, bestEffort, claim.sessionId, claim.now)
    db.exec(`RELEASE ${CLAIM_SAVEPOINT}`)
    inserted.push(...acquired)
  } catch (error) {
    db.exec(`ROLLBACK TO ${CLAIM_SAVEPOINT}`)
    db.exec(`RELEASE ${CLAIM_SAVEPOINT}`)
    console.warn('[agent-session-attachments] claim skipped:', {
      sessionId: claim.sessionId,
      error: error instanceof Error ? error.message : String(error)
    })
  }
  return { referenced: uploadIds, inserted }
}

export function releaseAgentSessionAttachmentClaims(
  db: Database.Database,
  sessionId: string,
  uploadIds: readonly string[]
): number {
  const remove = db.prepare(
    'DELETE FROM agent_session_attachment_claims WHERE upload_id = ? AND session_id = ?'
  )
  return uploadIds.reduce(
    (removed, uploadId) => removed + Number(remove.run(uploadId, sessionId).changes),
    0
  )
}

/** Mark only unclaimed uploads; subsequent claims must refuse them. */
export function markUnclaimedUploadForSweep(
  db: Database.Database,
  uploadId: string,
  now: number
): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO agent_session_attachment_sweeps (upload_id, started_at)
       SELECT ?, ? WHERE NOT EXISTS
         (SELECT 1 FROM agent_session_attachment_claims WHERE upload_id = ?)`
    )
    .run(uploadId, now, uploadId)
  return Number(result.changes) > 0
}

export function listUploadsBeingSwept(db: Database.Database): string[] {
  return db
    .prepare('SELECT upload_id FROM agent_session_attachment_sweeps')
    .all()
    .flatMap((row) =>
      typeof row === 'object' &&
      row !== null &&
      'upload_id' in row &&
      typeof row.upload_id === 'string'
        ? [row.upload_id]
        : []
    )
}

export function finishUploadSweep(db: Database.Database, uploadId: string): void {
  db.prepare('DELETE FROM agent_session_attachment_sweeps WHERE upload_id = ?').run(uploadId)
}

/** Recheck chat and disk facts on each sweep so orphan claims cannot preserve unused uploads. */
export function pruneAgentSessionAttachmentClaims(
  db: Database.Database,
  facts: {
    root: string
    recordedSessionIds: Pick<ReadonlySet<string>, 'has'> | null
    pairs?: readonly { uploadId: string; sessionId: string }[]
    sourceCustody?: (uploadId: string, sessionId: string) => JournalUploadCustody
  }
): number | 'unknown' {
  const rows =
    facts.pairs ??
    db
      .prepare('SELECT upload_id, session_id FROM agent_session_attachment_claims')
      .all()
      .flatMap((row) =>
        typeof row === 'object' &&
        row !== null &&
        'upload_id' in row &&
        'session_id' in row &&
        typeof row.upload_id === 'string' &&
        typeof row.session_id === 'string'
          ? [{ uploadId: row.upload_id, sessionId: row.session_id }]
          : []
      )
  const remove = db.prepare(
    'DELETE FROM agent_session_attachment_claims WHERE upload_id = ? AND session_id = ?'
  )
  let removed = 0
  for (const { uploadId, sessionId } of rows) {
    const chatGone = facts.recordedSessionIds !== null && !facts.recordedSessionIds.has(sessionId)
    let uploadGone = chatGone
    try {
      if (!chatGone) {
        lstatSync(join(facts.root, uploadId))
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      uploadGone = true
    }
    if (uploadGone) {
      const source = facts.sourceCustody?.(uploadId, sessionId)
      if (source === 'unknown') {
        return source
      }
      if (source === 'protected') {
        continue
      }
      removed += Number(remove.run(uploadId, sessionId).changes)
    }
  }
  return removed
}
