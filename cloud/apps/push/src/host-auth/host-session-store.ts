import { createHash, randomBytes } from 'node:crypto'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import { VerifiedSessionCache, type VerifiedSession } from './verified-session-cache.js'

export type IssuedPushSession = {
  sessionToken: string
  expiresAt: number
  hostFingerprint: string
}

export type PushSessionLookup =
  | VerifiedSession
  | { ok: false; reason: 'unknown_session' | 'session_expired' }

function hashSessionToken(sessionToken: string): string {
  return createHash('sha256').update(sessionToken).digest('base64url')
}

export class PushHostSessionStore {
  private readonly verified: VerifiedSessionCache

  constructor(
    private readonly database: PushDatabase,
    private readonly now: () => number = Date.now,
    private readonly databases: { replacement?: PushDatabase; housekeeping?: PushDatabase } = {}
  ) {
    this.verified = new VerifiedSessionCache(now)
  }

  async create(hostFingerprint: string): Promise<IssuedPushSession> {
    const sessionToken = randomBytes(32).toString('base64url')
    const createdAt = this.now()
    const expiresAt = createdAt + PUSH_LIMITS.sessionTtlMs
    const replaceSession = (this.databases.replacement ?? this.database).transaction(
      async (transaction) => {
        // One active session per desktop bounds rows even for self-minted hosts that flood proofs.
        await transaction.lockQuotaScope(`orca-push-session:${hostFingerprint}`)
        await transaction.query('DELETE FROM push_sessions WHERE host_fingerprint = ?', [
          hostFingerprint
        ])
        await transaction.query(
          `INSERT INTO push_sessions (token_hash, host_fingerprint, expires_at, created_at)
         VALUES (?, ?, ?, ?)`,
          [hashSessionToken(sessionToken), hostFingerprint, expiresAt, createdAt]
        )
      }
    )
    // Invalidate on failure too: a lost COMMIT reply can hide a committed replacement.
    await replaceSession.finally(() => this.verified.invalidateHost(hostFingerprint))
    return { sessionToken, expiresAt, hostFingerprint }
  }

  resolveCached(sessionToken: string): VerifiedSession | null {
    return this.verified.get(hashSessionToken(sessionToken))
  }

  async resolve(sessionToken: string): Promise<PushSessionLookup> {
    const tokenHash = hashSessionToken(sessionToken)
    // Requests that queued behind the first lookup of this token reuse its result.
    return (
      this.verified.get(tokenHash) ??
      (await this.verified.fill(tokenHash, () => this.readSession(tokenHash)))
    )
  }

  private async readSession(tokenHash: string): Promise<PushSessionLookup> {
    const [row] = await this.database.query(
      'SELECT host_fingerprint, expires_at FROM push_sessions WHERE token_hash = ?',
      [tokenHash]
    )
    if (!row) {
      return { ok: false, reason: 'unknown_session' }
    }
    const expiresAt = Number(row.expires_at)
    // No skew grace here: a 24h session that just expired should be re-minted
    // through the challenge, which is cheap and already handled by the host.
    if (this.now() > expiresAt) {
      return { ok: false, reason: 'session_expired' }
    }
    return { ok: true, hostFingerprint: String(row.host_fingerprint), expiresAt }
  }

  async pruneExpired(): Promise<number> {
    const [result] = await (this.databases.housekeeping ?? this.database).query(
      'DELETE FROM push_sessions WHERE expires_at < ?',
      [this.now()]
    )
    return Number(result?.changes ?? 0)
  }
}
