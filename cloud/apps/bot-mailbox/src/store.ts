import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { check } from './protocol.js'

export const day = 86400000

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

export function dataFile(dir = process.env.BOT_MAILBOX_DATA_DIR) {
  check(dir && isAbsolute(dir), 500, 'absolute_data_dir_required')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  check(
    process.platform === 'win32' || (statSync(dir).mode & 0o077) === 0,
    500,
    'private_data_dir_required'
  )
  return join(dir, 'mailbox.sqlite')
}

const schema = `
PRAGMA busy_timeout=3000;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
CREATE TABLE IF NOT EXISTS meta (
  spaceId TEXT PRIMARY KEY, instanceId TEXT NOT NULL, revision INTEGER DEFAULT 0,
  seq INTEGER DEFAULT 0, failures INTEGER DEFAULT 0, windowStart INTEGER DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS invites (
  spaceId TEXT, inviteId TEXT, hash TEXT NOT NULL, permissions TEXT NOT NULL,
  expiresAt INTEGER NOT NULL, usedAt INTEGER, revokedAt INTEGER,
  PRIMARY KEY(spaceId,inviteId), UNIQUE(spaceId,hash)
) STRICT;
CREATE TABLE IF NOT EXISTS devices (
  spaceId TEXT, deviceId TEXT, name TEXT NOT NULL, tokenHash TEXT NOT NULL,
  permissions TEXT NOT NULL, generation INTEGER DEFAULT 0, revokedAt INTEGER, lastPollAt INTEGER,
  PRIMARY KEY(spaceId,deviceId), UNIQUE(spaceId,tokenHash)
) STRICT;
CREATE TABLE IF NOT EXISTS publications (
  spaceId TEXT, publicationId TEXT, deviceId TEXT NOT NULL, localBotKey TEXT NOT NULL,
  generation INTEGER NOT NULL, displayName TEXT NOT NULL, description TEXT NOT NULL,
  allowFrom TEXT NOT NULL, active INTEGER NOT NULL,
  PRIMARY KEY(spaceId,publicationId), UNIQUE(spaceId,deviceId,generation,localBotKey)
) STRICT;
CREATE INDEX IF NOT EXISTS active_pubs ON publications(spaceId,deviceId) WHERE active=1;
CREATE INDEX IF NOT EXISTS inactive_pubs ON publications(spaceId) WHERE active=0;
CREATE TABLE IF NOT EXISTS chains (
  spaceId TEXT, rootChainId TEXT, maxHops INTEGER NOT NULL, createdAt INTEGER NOT NULL,
  stoppedAt INTEGER, stoppedByDeviceId TEXT, stopSeq INTEGER,
  PRIMARY KEY(spaceId,rootChainId)
) STRICT;
CREATE TABLE IF NOT EXISTS deliveries (
  spaceId TEXT, sourceDeviceId TEXT, messageId TEXT, targetDeviceId TEXT NOT NULL,
  rootChainId TEXT NOT NULL, parentMessageId TEXT, conversationId TEXT NOT NULL, replyTo TEXT,
  kind TEXT NOT NULL, sourcePublicationId TEXT NOT NULL, targetPublicationId TEXT NOT NULL,
  subject TEXT, body TEXT, bytes INTEGER NOT NULL, fingerprint TEXT NOT NULL,
  serverSeq INTEGER NOT NULL, hop INTEGER NOT NULL, expiresAt INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','acked','expired','chain_stopped','answered','declined')),
  PRIMARY KEY(spaceId,sourceDeviceId,messageId), UNIQUE(spaceId,serverSeq),
  UNIQUE(spaceId,rootChainId,messageId)
) STRICT;
CREATE INDEX IF NOT EXISTS stopped_chains ON chains(spaceId,stopSeq) WHERE stopSeq IS NOT NULL;
CREATE INDEX IF NOT EXISTS visits ON deliveries(spaceId,rootChainId,targetPublicationId);
CREATE INDEX IF NOT EXISTS inbox ON deliveries(spaceId,targetDeviceId,status,serverSeq);
CREATE INDEX IF NOT EXISTS status_lookup ON deliveries(spaceId,messageId);
CREATE INDEX IF NOT EXISTS expiry ON deliveries(spaceId,expiresAt);
CREATE INDEX IF NOT EXISTS queued_expiry ON deliveries(spaceId,expiresAt) WHERE status='queued';
CREATE INDEX IF NOT EXISTS deliveries_chain_expiry ON deliveries(spaceId,rootChainId,expiresAt);
CREATE INDEX IF NOT EXISTS delivery_source_pub ON deliveries(spaceId,sourcePublicationId);
CREATE INDEX IF NOT EXISTS delivery_target_pub ON deliveries(spaceId,targetPublicationId);
`

export const pruneDeliveriesSql = `DELETE FROM deliveries WHERE spaceId=:space AND expiresAt<=?
  AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.spaceId=:space
    AND d.rootChainId=deliveries.rootChainId AND d.expiresAt>?)`

export const prunePublicationsSql = `DELETE FROM publications WHERE spaceId=:space AND active=0
  AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.spaceId=:space
    AND d.sourcePublicationId=publications.publicationId)
  AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.spaceId=:space
    AND d.targetPublicationId=publications.publicationId)`

export class Store {
  readonly db: DatabaseSync
  readonly spaceId: string
  readonly instanceId: string
  readonly now: () => number

  constructor(file: string, now = Date.now) {
    this.now = now
    this.db = new DatabaseSync(file)
    this.db.exec(schema)
    const meta = this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO meta(spaceId,instanceId) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM meta)`
        )
        .run(randomUUID(), randomUUID())
      return this.db.prepare('SELECT spaceId,instanceId FROM meta').get() as {
        spaceId: string
        instanceId: string
      }
    })
    this.spaceId = meta.spaceId
    this.instanceId = meta.instanceId
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  get<T>(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).get({ space: this.spaceId }, ...params) as T | undefined
  }

  all<T>(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).all({ space: this.spaceId }, ...params) as T[]
  }

  run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run({ space: this.spaceId }, ...params).changes
  }

  sequence() {
    return this.get<{ seq: number }>(
      'UPDATE meta SET seq=seq+1 WHERE spaceId=:space RETURNING seq'
    )!.seq
  }

  revision() {
    return this.get<{ revision: number }>('SELECT revision FROM meta WHERE spaceId=:space')!
      .revision
  }

  withdraw(deviceId: string) {
    this.run(
      'UPDATE publications SET active=0 WHERE spaceId=:space AND deviceId=? AND active=1',
      deviceId
    )
    this.run(
      `UPDATE deliveries SET status='expired',body=NULL,subject=NULL WHERE spaceId=:space AND status='queued'
      AND (targetDeviceId=? OR sourceDeviceId=?)`,
      deviceId,
      deviceId
    )
    this.run('UPDATE meta SET revision=revision+1 WHERE spaceId=:space')
  }

  expire() {
    this.run(
      `UPDATE deliveries SET status='expired',body=NULL,subject=NULL
      WHERE spaceId=:space AND status='queued' AND expiresAt<=?`,
      this.now()
    )
  }

  maintain() {
    this.transaction(() => {
      this.expire()
      const cutoff = this.now() - 7 * day
      this.run('DELETE FROM invites WHERE spaceId=:space AND expiresAt<=?', cutoff)
      this.run(pruneDeliveriesSql, cutoff + day, cutoff + day)
      this.run(
        `DELETE FROM chains WHERE spaceId=:space AND createdAt<=? AND NOT EXISTS
        (SELECT 1 FROM deliveries d WHERE d.spaceId=:space AND d.rootChainId=chains.rootChainId)`,
        cutoff
      )
      this.run(prunePublicationsSql)
    })
  }
}
