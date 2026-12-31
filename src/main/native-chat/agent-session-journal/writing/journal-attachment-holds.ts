import type Database from '../../../sqlite/sync-database'
import {
  claimAgentSessionAttachmentsInTransaction,
  type AgentSessionAttachmentClaim
} from '../../agent-session-attachments/agent-session-attachment-claims'

/** Only the journal writer may retract a claim. A restart loses the proof, never the claim.
 * Other writes use INSERT OR IGNORE, so even an insert that finds the row must revoke rollback. */
export function holdAttachmentClaim(
  db: Database.Database,
  claim: AgentSessionAttachmentClaim,
  holdId: string
): { referenced: Set<string>; inserted: string[] } {
  // DDL flushes the writer's statement cache, so install the guards once on this connection.
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name='attachment_holds'")
      .get()
  ) {
    db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS attachment_holds (
      upload_id TEXT NOT NULL, session_id TEXT NOT NULL, hold_id TEXT NOT NULL,
      PRIMARY KEY (session_id, upload_id, hold_id)
    ) WITHOUT ROWID;
    CREATE TEMP TRIGGER IF NOT EXISTS keep_attachment_claim
    BEFORE INSERT ON main.agent_session_attachment_claims BEGIN
      DELETE FROM attachment_holds WHERE upload_id=NEW.upload_id AND session_id=NEW.session_id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS forget_attachment_claim
    AFTER DELETE ON main.agent_session_attachment_claims BEGIN
      DELETE FROM attachment_holds WHERE upload_id=OLD.upload_id AND session_id=OLD.session_id;
    END;
  `)
  }
  const held = new Set(
    db
      .prepare('SELECT DISTINCT upload_id FROM attachment_holds WHERE session_id=?')
      .all(claim.sessionId)
      .map((row) => String(row.upload_id))
  )
  const result = claimAgentSessionAttachmentsInTransaction(db, claim, held)
  // Join only provisional claims and those we inserted. Existing ordinary claims are permanent.
  const add = db.prepare('INSERT INTO attachment_holds VALUES (?, ?, ?)')
  for (const id of result.referenced) {
    if (result.inserted.includes(id) || held.has(id)) {
      add.run(id, claim.sessionId, holdId)
    }
  }
  return result
}

export function settleAttachmentClaim(
  db: Database.Database,
  holdId: string,
  admitted: boolean
): void {
  if (admitted) {
    // Once delivered, no other pending send can retract this chat's claim.
    db.prepare(`DELETE FROM attachment_holds WHERE (upload_id,session_id) IN
      (SELECT upload_id,session_id FROM attachment_holds WHERE hold_id=?)`).run(holdId)
    return
  }
  db.prepare(`DELETE FROM agent_session_attachment_claims WHERE (upload_id,session_id) IN (
    SELECT h.upload_id,h.session_id FROM attachment_holds h WHERE h.hold_id=?
      AND NOT EXISTS (SELECT 1 FROM attachment_holds other
        WHERE other.upload_id=h.upload_id AND other.session_id=h.session_id AND other.hold_id!=h.hold_id)
  )`).run(holdId)
  db.prepare('DELETE FROM attachment_holds WHERE hold_id=?').run(holdId)
}
