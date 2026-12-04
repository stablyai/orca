import type Database from '../../../sqlite/sync-database'
import { withProfileStateWriteTransaction } from '../database/profile-state-write-transaction'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { isRecord, ProfileStateRevisionConflictError } from './profile-state-document-validation'

export type ProfileSlackMirrorWrite = {
  folderId: string
  externalId: string
  sessionId: string
  botId: string
  firstKey: string
  previousKey: string
  payload: string
}

function hasCheckpoints(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='profile_slack_mirror_writes'").get()
}

/** The old folder document stays readable. These rows protect Slack calls between profile saves. */
export function writeProfileSlackMirror(
  db: Database.Database,
  expectedRevision: number,
  write: ProfileSlackMirrorWrite
): void {
  withProfileStateWriteTransaction(db, () => {
    const actualRevision = readProfileStateRevision(db)
    if (actualRevision !== expectedRevision) {
      throw new ProfileStateRevisionConflictError(expectedRevision, actualRevision)
    }
    db.exec(`CREATE TABLE IF NOT EXISTS profile_slack_mirror_writes (
      ordinal INTEGER PRIMARY KEY,
      folder_id TEXT NOT NULL, external_id TEXT NOT NULL, session_id TEXT NOT NULL,
      bot_id TEXT NOT NULL, first_key TEXT NOT NULL, previous_key TEXT NOT NULL,
      folder_revision INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
      UNIQUE (folder_id, external_id, session_id, bot_id, first_key)
    )`)
    const key = [write.folderId, write.externalId, write.sessionId, write.botId, write.firstKey]
    const result = db
      .prepare(`INSERT OR REPLACE INTO profile_slack_mirror_writes
      (folder_id, external_id, session_id, bot_id, first_key, previous_key, folder_revision, payload)
      SELECT ?, ?, ?, ?, ?, COALESCE((SELECT previous_key FROM profile_slack_mirror_writes
        WHERE folder_id=? AND external_id=? AND session_id=? AND bot_id=? AND first_key=?
          AND folder_revision=folder.revision), ?), folder.revision, ?
      FROM profile_state_documents AS folder WHERE folder.domain='folderWorkspaces'`)
      .run(...key, ...key, write.previousKey, write.payload)
    if (!result.changes) {
      throw new Error('Slack mirror has no saved folder catalog')
    }
  })
}

/** The regular writer folds the live link state into the folder document in this transaction. */
export function clearProfileSlackMirrorWrites(
  db: Database.Database,
  replacements?: readonly { domain: string }[]
): void {
  if (
    (!replacements || replacements.some(({ domain }) => domain === 'folderWorkspaces')) &&
    hasCheckpoints(db)
  ) {
    db.exec('DELETE FROM profile_slack_mirror_writes')
  }
}

export function readProfileSlackMirrorWrites(db: Database.Database, folderRevision: unknown) {
  return typeof folderRevision === 'number' && hasCheckpoints(db)
    ? db
        .prepare(`SELECT folder_id, external_id, session_id, bot_id, first_key, previous_key,
        payload, folder_revision=? AS current FROM profile_slack_mirror_writes
        WHERE folder_revision<=? ORDER BY ordinal`)
        .all(folderRevision, folderRevision)
    : []
}

function threadKey(externalId: unknown, sessionId: unknown, botId: unknown): string {
  return JSON.stringify([externalId, sessionId, botId])
}

export function recoverProfileSlackMirrors(
  rows: ReturnType<typeof readProfileSlackMirrorWrites>,
  folders: unknown
): boolean {
  if (!Array.isArray(folders) || !rows.length) {
    return false
  }
  const byFolder = new Map<string, Map<string, typeof rows>>()
  for (const row of rows) {
    const folderId = String(row.folder_id)
    const links = byFolder.get(folderId) ?? new Map<string, typeof rows>()
    const key = threadKey(row.external_id, row.session_id, row.bot_id)
    const writes = links.get(key) ?? []
    writes.push(row)
    links.set(key, writes)
    byFolder.set(folderId, links)
  }
  let restored = false
  const folderRows: unknown[] = folders
  for (const folder of folderRows) {
    if (!isRecord(folder) || typeof folder.id !== 'string') {
      continue
    }
    const byThread = byFolder.get(folder.id)
    if (!byThread) {
      continue
    }
    const currentLinks: unknown[] = Array.isArray(folder.externalConversations)
      ? folder.externalConversations
      : []
    const nextLinks = currentLinks.map((link) => {
      if (!isRecord(link) || link.source !== 'slack' || !isRecord(link.bot)) {
        return link
      }
      const key = threadKey(link.externalId, link.sessionId, link.bot.botId)
      const writes = byThread.get(key)
      if (!writes) {
        return link
      }
      byThread.delete(key)
      const last = writes.at(-1)!
      const snapshot: unknown = JSON.parse(String(last.payload))
      if (last.current && isRecord(snapshot) && isRecord(snapshot.link)) {
        restored = true
        return {
          ...link,
          mirrorPosts: snapshot.link.mirrorPosts,
          mirrorHeld: snapshot.link.mirrorHeld
        }
      }
      let recovered = link
      for (const { payload, first_key, previous_key } of writes) {
        const checkpoint: unknown = JSON.parse(String(payload))
        if (isRecord(checkpoint)) {
          recovered = recoverReplacementAfterLegacyWrite(
            recovered,
            checkpoint,
            String(first_key),
            String(previous_key)
          )
        }
      }
      restored ||= recovered !== link
      return recovered
    })
    for (const writes of byThread.values()) {
      const last = writes.at(-1)!
      const snapshot: unknown = JSON.parse(String(last.payload))
      if (
        last.current &&
        isRecord(snapshot) &&
        isRecord(snapshot.link) &&
        !currentLinks.some(
          (entry) =>
            isRecord(entry) &&
            (entry.externalId === last.external_id || entry.sessionId === last.session_id)
        )
      ) {
        nextLinks.push(snapshot.link)
        restored = true
      }
    }
    folder.externalConversations = nextLinks
  }
  return restored
}

/** An older writer can save another folder after we delete A and reserve B. Advance only the post
 *  whose old cloud key it still holds. A removed post stays removed. */
function recoverReplacementAfterLegacyWrite(
  link: Record<string, unknown>,
  checkpoint: Record<string, unknown>,
  firstKey: string,
  previousKey: string
): Record<string, unknown> {
  const { postKey, link: saved } = checkpoint
  if (
    !isRecord(link.mirrorPosts) ||
    !isRecord(saved) ||
    !isRecord(saved.mirrorPosts) ||
    typeof postKey !== 'string' ||
    previousKey === postKey ||
    Object.hasOwn(link.mirrorPosts, postKey) ||
    (!Object.hasOwn(link.mirrorPosts, previousKey) && !Object.hasOwn(link.mirrorPosts, firstKey))
  ) {
    return link
  }
  const next = saved.mirrorPosts[postKey]
  if (!isRecord(next)) {
    return link
  }
  const mirrorPosts = { ...link.mirrorPosts, [postKey]: next }
  delete mirrorPosts[previousKey]
  delete mirrorPosts[firstKey]
  const held: unknown[] = Array.isArray(link.mirrorHeld) ? link.mirrorHeld : []
  return {
    ...link,
    mirrorPosts,
    mirrorHeld: held.map((entry) => {
      if (!isRecord(entry) || !Array.isArray(entry.waiting)) {
        return entry
      }
      const waiting: unknown[] = entry.waiting
      return {
        ...entry,
        waiting: waiting.map((key) => (key === previousKey || key === firstKey ? postKey : key))
      }
    })
  }
}
