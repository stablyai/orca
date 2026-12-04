/**
 * Live grants to use a key through Orca's local gateway, in main's memory only: never written to disk,
 * gone when Orca quits. A grant names the key by id, so its current hosts and slot apply to each
 * request, and carries who it is for and how that was approved. It holds no value.
 *
 * A `keys run` grant is a lease its CLI renews while the child runs and ends when the child exits; a
 * CLI that dies stops renewing, so the grant lapses. A bot launch's grant lasts until that launch
 * ends (its start fails or its agent stops in any way), the chat launches again, or the time limit. No
 * grant lives past {@link API_KEY_GRANT_MAX_MS}.
 */
import { randomBytes } from 'node:crypto'
import type { ApiKeyAuditRecord, ApiKeyEnvLaunch } from '../../shared/api-keys/api-keys-types'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'

export const API_KEY_RUN_LEASE_MS = 2 * 60_000
export const API_KEY_RUN_RENEW_EVERY_MS = 30_000
export const API_KEY_GRANT_MAX_MS = 12 * 60 * 60_000
const MAX_GRANTS = 1_000

/** 32 random bytes, base64url: a grant token or a `keys run` id. */
export const API_KEY_GRANT_TOKEN = /^[A-Za-z0-9_-]{43}$/

export function newApiKeyGrantToken(): string {
  return randomBytes(32).toString('base64url')
}

export type ApiKeyGrant = {
  /** In the gateway address. */
  token: string
  /** Its grants end together: a `keys run`'s run id, or `bot-session:<sessionId>`. */
  owner: string
  entryId: string
  /** For the audit line when the key is gone by the time a request comes. */
  keyName: string
  caller: BrowserPasswordAgentAuditCaller
  /** How the grant was approved; each request under it records the same. */
  approval: ApiKeyAuditRecord['approval']
  launch: ApiKeyEnvLaunch
  /** A bot launch's: the chat's launch fence, which the stop of that launch's agent reports. */
  fence?: number
  program?: string
  /** When it lapses unless renewed. */
  expiresAt: number
  /** Never renewed past this. */
  endsBy: number
}

export type ApiKeyGrantFields = Omit<ApiKeyGrant, 'token' | 'expiresAt' | 'endsBy'>

export function botSessionGrantOwner(sessionId: string): string {
  return `bot-session:${sessionId}`
}

export class ApiKeyGrants {
  private readonly byToken = new Map<string, ApiKeyGrant>()

  constructor(private readonly now: () => number = Date.now) {}

  /** A new grant for `leaseMs`; null when too many are live. */
  add(fields: ApiKeyGrantFields, leaseMs: number): ApiKeyGrant | null {
    this.prune()
    if (this.byToken.size >= MAX_GRANTS) {
      return null
    }
    const at = this.now()
    const endsBy = at + API_KEY_GRANT_MAX_MS
    const grant: ApiKeyGrant = {
      ...fields,
      token: newApiKeyGrantToken(),
      expiresAt: Math.min(at + leaseMs, endsBy),
      endsBy
    }
    this.byToken.set(grant.token, grant)
    return grant
  }

  /** The grant while it lasts; null once it ended, lapsed, or never was. */
  live(token: string): ApiKeyGrant | null {
    const grant = this.byToken.get(token)
    if (!grant) {
      return null
    }
    if (this.now() >= grant.expiresAt) {
      this.byToken.delete(token)
      return null
    }
    return grant
  }

  /** Extends the owner's live grants by `leaseMs`, up to their limit; false when none is left. */
  renew(owner: string, leaseMs: number): boolean {
    const at = this.now()
    let any = false
    for (const grant of this.byToken.values()) {
      if (grant.owner !== owner || !this.live(grant.token)) {
        continue
      }
      grant.expiresAt = Math.min(at + leaseMs, grant.endsBy)
      any = true
    }
    return any
  }

  end(owner: string): void {
    // Deleting the entry a Map iterator is on is safe.
    for (const grant of this.byToken.values()) {
      if (grant.owner === owner) {
        this.byToken.delete(grant.token)
      }
    }
  }

  /** Ends the owner's grants from launches up to `fence`; a later launch's stay. */
  endLaunch(owner: string, fence: number): void {
    for (const grant of this.byToken.values()) {
      if (grant.owner === owner && grant.fence !== undefined && grant.fence <= fence) {
        this.byToken.delete(grant.token)
      }
    }
  }

  private prune(): void {
    for (const token of this.byToken.keys()) {
      this.live(token)
    }
  }
}
