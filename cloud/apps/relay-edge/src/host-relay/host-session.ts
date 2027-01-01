// The host's stored session (generation, resume secret, orphan mark) and the record of its last
// control close.
import { ASSIGNMENT_LIMITS } from '../../../../packages/relay-contract/src/assignment-invariants'
import { relayHostCloseReasonFrom } from '../../../../packages/relay-contract/src/host-close-reason'

const SESSION_KEY = 'session'
// Diagnostics only: the host's last control close, read once by the next activation.
const LAST_CONTROL_CLOSE_KEY = 'lastControlClose'

export type Session = {
  generation: number
  resumeSecretHash: string
  userId: string
  profileId: string
  organizationId: string
  orphanedAt: number | null
  // The host's own close reason ('signed-out'), echoed on later phone 4404s, like the cells.
  closeReason?: { reason: string; expiresAt: number }
}
type LastControlClose = { goneAt: number; closedAt: number; code: number }

export class HostSession {
  // A reset (code update past max_delay, runtime restart, eviction) drops sockets without close
  // events. A stored session with no live control is then treated as orphaned from this boot, so the
  // desktop can rebind within the grace and keep splices, which live in SpliceRelay objects.
  private readonly bootAt = Date.now()
  // undefined: not read yet; null: none stored.
  private cached: Session | null | undefined = undefined

  constructor(private readonly storage: DurableObjectStorage) {}

  async read(): Promise<Session | undefined> {
    if (this.cached === undefined) {
      this.cached = (await this.storage.get<Session>(SESSION_KEY)) ?? null
    }
    return this.cached ?? undefined
  }

  async save(session: Session): Promise<void> {
    try {
      await this.storage.put<Session>(SESSION_KEY, session)
      this.cached = session
    } catch (error) {
      this.cached = undefined
      throw error
    }
  }

  forget(): void {
    this.cached = undefined
  }

  // Of a session with no other control seated.
  withinOrphanGrace(session: Session, now: number, graceMs: number): boolean {
    return now - (session.orphanedAt === null ? this.bootAt : session.orphanedAt) <= graceMs
  }

  lastControlClose(): Promise<LastControlClose | undefined> {
    return this.storage.get<LastControlClose>(LAST_CONTROL_CLOSE_KEY)
  }

  recordControlClose(close: LastControlClose): Promise<void> {
    return this.storage.put<LastControlClose>(LAST_CONTROL_CLOSE_KEY, close)
  }

  forgetControlClose(): Promise<boolean> {
    return this.storage.delete(LAST_CONTROL_CLOSE_KEY)
  }
}

// The session once its control is gone, remembering the reason the host gave, if any.
export function orphaned(session: Session, orphanedAt: number, closeReason: string): Session {
  const hostReason = relayHostCloseReasonFrom(closeReason)
  return {
    ...session,
    orphanedAt,
    ...(hostReason
      ? {
          closeReason: {
            reason: hostReason,
            expiresAt: Date.now() + ASSIGNMENT_LIMITS.dormantTtlMs
          }
        }
      : {})
  }
}

export function rememberedCloseReason(session: Session | undefined): string | undefined {
  return session?.closeReason && session.closeReason.expiresAt > Date.now()
    ? session.closeReason.reason
    : undefined
}
