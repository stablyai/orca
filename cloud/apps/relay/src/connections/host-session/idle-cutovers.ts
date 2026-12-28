import { RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME } from '@orca-cloud/relay-contract/control-messages'
import type {
  IdleRegionalRehomeCommit,
  IdleRegionalRehomeDeferReason,
  IdleRegionalRehomeResult
} from '@orca-cloud/relay-contract/idle-regional-rehome'
import type { HostCapabilities } from './host-capabilities.js'
import type { HostDrains } from './host-drains.js'
import type { HostSession } from './host-session.js'
import type { HostSessionContext, RelayIdentityKey } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'

// Past the 135-150 s liveness close, so a host that wakes briefly then sleeps never gets a move.
const IDLE_REHOME_MIN_CONTROL_AGE_MS = 180_000

export type IdleRehomeRequest = RelayIdentityKey & {
  attemptId: string
  sourceAssignmentEpoch: number
  sourceGeneration: number
  sourceCellIncarnation: string
  targetCellId: string
}

type CommitRehome = () => Promise<IdleRegionalRehomeCommit>
type ReconcileRehome = () => Promise<'committed' | 'not-committed' | 'stale'>

// Moves a host only while nothing runs for it here: work holds a move off, and a move in
// progress refuses new work.
export class IdleCutovers {
  private readonly runningWork = new Map<string, number>()
  private readonly attempts = new Map<
    string,
    {
      attemptId: string
      authorityKey: string
      promise: Promise<IdleRegionalRehomeResult>
    }
  >()

  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly capabilities: HostCapabilities,
    private readonly drains: HostDrains
  ) {}

  inProgress(hostId: string): boolean {
    return this.attempts.has(hostId)
  }

  // Returns how to end the work, or null when the host is being moved.
  beginWork(hostId: string): (() => void) | null {
    if (this.attempts.has(hostId)) {
      return null
    }
    this.runningWork.set(hostId, (this.runningWork.get(hostId) ?? 0) + 1)
    return () => {
      const remaining = (this.runningWork.get(hostId) ?? 1) - 1
      if (remaining === 0) {
        this.runningWork.delete(hostId)
      } else {
        this.runningWork.set(hostId, remaining)
      }
    }
  }

  async rehome(
    input: IdleRehomeRequest,
    commit: CommitRehome,
    reconcile: ReconcileRehome
  ): Promise<IdleRegionalRehomeResult> {
    const authorityKey = JSON.stringify([
      input.userId,
      input.sourceAssignmentEpoch,
      input.sourceGeneration,
      input.sourceCellIncarnation,
      input.targetCellId
    ])
    const prior = this.attempts.get(input.relayHostId)
    if (prior) {
      if (prior.attemptId !== input.attemptId) {
        return { outcome: 'busy' }
      }
      return prior.authorityKey === authorityKey ? prior.promise : { outcome: 'stale' }
    }
    const session = this.sessions.get(input)
    if (
      this.drains.isCellDraining() ||
      !session ||
      session.state !== 'active' ||
      session.generation !== input.sourceGeneration ||
      session.assignmentEpoch !== input.sourceAssignmentEpoch ||
      this.context.cellIncarnation !== input.sourceCellIncarnation
    ) {
      const durable = await reconcile()
      return { outcome: durable === 'committed' ? 'committed' : 'stale' }
    }
    if (!this.capabilities.has(session.socket, RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME)) {
      return { outcome: 'deferred', reason: 'host-unsupported' }
    }
    if (!this.isIdle(session)) {
      return { outcome: 'busy' }
    }
    const revision = session.authorityRevision
    const promise = Promise.resolve().then(async () => {
      let outcome: IdleRegionalRehomeCommit['outcome']
      // The commit's reason survives only while the outcome stays deferred;
      // a reconcile that finds a durable outcome answers with that instead.
      let reason: IdleRegionalRehomeDeferReason | undefined
      try {
        const commitResult = await commit()
        outcome = commitResult.outcome
        reason = commitResult.reason
        if (outcome === 'deferred') {
          const durable = await reconcile()
          outcome = durable === 'not-committed' ? 'deferred' : durable
          if (outcome !== 'deferred') {
            reason = undefined
          }
        }
      } catch {
        let delay = 100
        for (;;) {
          try {
            const durable = await reconcile()
            outcome = durable === 'not-committed' ? 'deferred' : durable
            reason = undefined
            break
          } catch {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delay)
              timer.unref?.()
            })
            delay = Math.min(delay * 2, 5000)
          }
        }
      }
      if (
        this.sessions.isCurrent(session) &&
        (outcome !== 'deferred' ||
          this.drains.isCellDraining() ||
          session.authorityRevision !== revision)
      ) {
        this.drains.closeSession(session)
      }
      if (this.attempts.get(input.relayHostId)?.promise === promise) {
        this.attempts.delete(input.relayHostId)
      }
      return reason === undefined ? { outcome } : { outcome, reason }
    })
    this.attempts.set(input.relayHostId, { attemptId: input.attemptId, authorityKey, promise })
    return promise
  }

  private isIdle(session: HostSession): boolean {
    const { connections } = session
    return (
      (this.runningWork.get(session.relayHostId) ?? 0) === 0 &&
      connections.attachedCount === 0 &&
      connections.spliceCount === 0 &&
      connections.pendingCount === 0 &&
      this.context.now() - session.controlWiredAt >= IDLE_REHOME_MIN_CONTROL_AGE_MS
    )
  }
}
