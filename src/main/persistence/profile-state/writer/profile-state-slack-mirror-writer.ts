import type Database from '../../../sqlite/sync-database'
import { withProfileStateWriteTransaction } from '../database/profile-state-write-transaction'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { ProfileStateRevisionConflictError } from '../documents/profile-state-document-validation'
import {
  SLACK_MIRROR_WRITE_PREFIX,
  type ProfileSlackMirrorWrite
} from '../documents/profile-state-slack-mirror'

/** The legacy folder document stays readable while the worker protects individual Slack calls. */
export function writeProfileSlackMirror(
  db: Database.Database | undefined,
  expectedRevision: number,
  write: ProfileSlackMirrorWrite
): void {
  if (!db) {
    throw new Error('Slack mirror has no open profile database')
  }
  withProfileStateWriteTransaction(db, () => {
    const actualRevision = readProfileStateRevision(db)
    if (actualRevision !== expectedRevision) {
      throw new ProfileStateRevisionConflictError(expectedRevision, actualRevision)
    }
    const { folderId, externalId, sessionId, botId, firstKey, previousKey, payload } = write
    const key =
      SLACK_MIRROR_WRITE_PREFIX + JSON.stringify([folderId, externalId, sessionId, botId, firstKey])
    const result = db
      .prepare(`INSERT OR REPLACE INTO profile_state_meta (key, value)
        SELECT ?, json_object(
          'folderId', ?, 'externalId', ?, 'sessionId', ?, 'botId', ?, 'firstKey', ?,
          'previousKey', COALESCE((SELECT json_extract(value, '$.previousKey')
            FROM profile_state_meta WHERE key=?
              AND json_extract(value, '$.folderRevision')=folder.revision), ?),
          'folderRevision', folder.revision, 'payload', json(?)
        ) FROM profile_state_documents AS folder WHERE folder.domain='folderWorkspaces'`)
      .run(key, folderId, externalId, sessionId, botId, firstKey, key, previousKey, payload)
    if (!result.changes) {
      throw new Error('Slack mirror has no saved folder catalog')
    }
  })
}
