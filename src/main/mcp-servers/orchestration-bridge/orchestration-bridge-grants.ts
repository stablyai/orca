// One Codex launch's right to call the bridge. Only the token's hash is kept, in memory, so a grant
// ends with this run of Orca.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export type OrchestrationBridgeGrant = {
  readonly id: string
  readonly sessionId: string
  /** Its real path at launch; the chat keeps no rule once that path leads elsewhere. */
  readonly workspacePath: string
  readonly launchFence: number
  readonly createdAt: number
  readonly revoked: boolean
  /** Aborts when the grant is revoked, closing any approval it is waiting on. */
  readonly signal: AbortSignal
}

type StoredGrant = {
  grant: OrchestrationBridgeGrant
  tokenHash: Buffer
  abort: AbortController
}

const hashOf = (token: string): Buffer => createHash('sha256').update(token).digest()

export class OrchestrationBridgeGrants {
  private readonly byId = new Map<string, StoredGrant>()

  constructor(private readonly onRevoked: (grantId: string) => void = () => {}) {}

  /** A session has one grant: a new launch's replaces the last one's. */
  mint(of: { sessionId: string; workspacePath: string; launchFence: number }): {
    grant: OrchestrationBridgeGrant
    token: string
  } {
    for (const { grant } of this.byId.values()) {
      if (grant.sessionId === of.sessionId && grant.launchFence > of.launchFence) {
        throw new Error('A newer launch of this chat already has a grant')
      }
    }
    this.revokeSession(of.sessionId)
    const token = randomBytes(32).toString('base64url')
    const abort = new AbortController()
    const grant: OrchestrationBridgeGrant = {
      id: randomBytes(16).toString('base64url'),
      sessionId: of.sessionId,
      workspacePath: of.workspacePath,
      launchFence: of.launchFence,
      createdAt: Date.now(),
      signal: abort.signal,
      get revoked() {
        return abort.signal.aborted
      }
    }
    this.byId.set(grant.id, { grant, tokenHash: hashOf(token), abort })
    return { grant, token }
  }

  any(): boolean {
    return this.byId.size > 0
  }

  authenticate(grantId: string, token: string): OrchestrationBridgeGrant | null {
    const stored = this.byId.get(grantId)
    return stored && timingSafeEqual(stored.tokenHash, hashOf(token)) ? stored.grant : null
  }

  /** `throughFence`: an ended launch's late event leaves a newer launch's grant alone. */
  revokeSession(sessionId: string, throughFence = Number.POSITIVE_INFINITY): void {
    for (const { grant } of this.byId.values()) {
      if (grant.sessionId === sessionId && grant.launchFence <= throughFence) {
        this.revoke(grant.id)
      }
    }
  }

  revokeAll(): void {
    for (const id of this.byId.keys()) {
      this.revoke(id)
    }
  }

  private revoke(id: string): void {
    const stored = this.byId.get(id)
    if (stored) {
      this.byId.delete(id)
      stored.abort.abort()
      this.onRevoked(id)
    }
  }
}
