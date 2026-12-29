import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Opens the sessions database, creating and migrating its tables. */
export function openSessionDb(dataDir: string): DatabaseSync {
  const db = new DatabaseSync(join(dataDir, 'sessions.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, challenge TEXT NOT NULL, nonce TEXT NOT NULL, state TEXT NOT NULL, redirect TEXT NOT NULL, profile TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, profile TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS refresh (hash TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS access (hash TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), expires INTEGER NOT NULL);`)
  const columns = db.prepare('PRAGMA table_info(refresh)').all() as { name: string }[]
  if (!columns.some((column) => column.name === 'rotated_at')) {
    db.exec('ALTER TABLE refresh ADD COLUMN rotated_at INTEGER')
  }
  if (!columns.some((column) => column.name === 'successor')) {
    db.exec('ALTER TABLE refresh ADD COLUMN successor TEXT')
  }
  for (const table of ['codes', 'sessions']) {
    const fields = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    for (const field of ['user_id', 'email', 'name', 'email_verified']) {
      if (!fields.some((column) => column.name === field)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${field} TEXT`)
      }
    }
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS upstream_states (hash TEXT PRIMARY KEY, params TEXT NOT NULL, verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL)'
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS profiles (user_id TEXT NOT NULL, local_profile TEXT NOT NULL, profile TEXT NOT NULL, PRIMARY KEY (user_id, local_profile))'
  )
  return db
}

/** One cloud profile per (user, local Orca profile), so signing in again keeps relay pairings. */
export function stableCloudProfile(db: DatabaseSync, userId: string, localProfile: string): string {
  db.prepare('INSERT OR IGNORE INTO profiles (user_id,local_profile,profile) VALUES (?,?,?)').run(
    userId,
    localProfile,
    randomUUID()
  )
  const row = db
    .prepare('SELECT profile FROM profiles WHERE user_id=? AND local_profile=?')
    .get(userId, localProfile) as { profile: string }
  return row.profile
}

/** Encrypts the rotated refresh token kept for the replay grace window. */
export function refreshSealer(secret: string) {
  const encryptionKey = createHash('sha256').update('orca-refresh-replay:').update(secret).digest()
  const seal = (value: string) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')
  }
  const unseal = (value: string) => {
    const bytes = Buffer.from(value, 'base64url'),
      decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
  }
  return { seal, unseal }
}
