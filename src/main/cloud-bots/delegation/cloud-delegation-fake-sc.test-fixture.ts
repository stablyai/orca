// An in-memory Sandbox Control for C1d: idempotent PUT by attempt id and body, a consumer recorded per
// attempt, consume as a CAS on consumed_generation, and sticky cancels. `drop` runs a call there and
// then loses its answer, as a crash or a cut connection right after D1 committed would.
import type {
  DelegationAttempt,
  PutDelegationAttemptRequest
} from '../../../shared/cloud-bots/bot-delegation-wire'
import { CloudDelegationError, type CloudDelegationClient } from './cloud-delegation-client'

type Stored = { attempt: DelegationAttempt; body: string | null }
type Method = keyof CloudDelegationClient

export class FakeSandboxControl {
  readonly attempts = new Map<string, Stored>()
  /** Attempts actually allocated (a replayed PUT allocates none). */
  allocated = 0
  /** Cancels answer 403, as Orca Cloud does for an attempt that is not this caller's. */
  failCancel = false
  private dropped = new Set<Method>()
  private offline = false
  private clock = 1_000

  drop(method: Method): void {
    this.dropped.add(method)
  }

  setOffline(offline: boolean): void {
    this.offline = offline
  }

  finish(
    attemptId: string,
    state: DelegationAttempt['state'],
    extra: Partial<DelegationAttempt> = {}
  ): void {
    const stored = this.require(attemptId)
    stored.attempt = {
      ...stored.attempt,
      state,
      ...extra,
      updatedAt: ++this.clock,
      finishedAt: this.clock
    }
  }

  client(): CloudDelegationClient {
    const run = async <T>(method: Method, op: () => T): Promise<T> => {
      if (this.offline) {
        throw new CloudDelegationError(0, 'unavailable', 'offline')
      }
      const result = op()
      if (this.dropped.delete(method)) {
        throw new CloudDelegationError(0, 'timeout', 'answer lost')
      }
      return structuredClone(result)
    }
    return {
      put: (attemptId, body) => run('put', () => this.put(attemptId, body)),
      get: (attemptId) => run('get', () => this.require(attemptId).attempt),
      listUnconsumed: (consumer) =>
        run('listUnconsumed', () => {
          const open = [...this.attempts.values()].filter(
            (s) => s.attempt.consumedGeneration === null
          )
          return {
            attempts: open.filter((s) => s.attempt.consumer === consumer).map((s) => s.attempt),
            ownedElsewhere: open.filter((s) => s.attempt.consumer !== consumer).length
          }
        }),
      consume: (attemptId, body) =>
        run('consume', () => this.consume(attemptId, body.consumer, body.generation)),
      cancel: (attemptId, body) => run('cancel', () => this.cancel(attemptId, body.consumer))
    }
  }

  private put(attemptId: string, body: PutDelegationAttemptRequest): DelegationAttempt {
    const text = JSON.stringify(body)
    const known = this.attempts.get(attemptId)
    if (known) {
      if (known.body !== null && known.body !== text) {
        throw new CloudDelegationError(
          409,
          'attempt_conflict',
          'Another request made this attempt.'
        )
      }
      return known.attempt
    }
    this.allocated += 1
    const attempt: DelegationAttempt = {
      attemptId,
      state: 'accepted',
      consumer: body.consumer,
      consumerGeneration: body.consumerGeneration,
      consumedGeneration: null,
      createdAt: ++this.clock,
      updatedAt: this.clock
    }
    this.attempts.set(attemptId, { attempt, body: text })
    return attempt
  }

  private consume(attemptId: string, consumer: string, generation: number): DelegationAttempt {
    const stored = this.require(attemptId)
    const { attempt } = stored
    if (attempt.consumer !== consumer) {
      throw new CloudDelegationError(409, 'consumer_mismatch', 'Owned by another installation.')
    }
    if (attempt.consumedGeneration === null) {
      stored.attempt = { ...attempt, consumedGeneration: generation, updatedAt: ++this.clock }
    } else if (attempt.consumedGeneration !== generation) {
      throw new CloudDelegationError(
        409,
        'consume_generation_mismatch',
        'Consumed under another generation.'
      )
    }
    return stored.attempt
  }

  private cancel(attemptId: string, consumer: string): DelegationAttempt {
    if (this.failCancel) {
      throw new CloudDelegationError(403, 'forbidden', 'Not yours.')
    }
    const known = this.attempts.get(attemptId)
    if (!known) {
      // Sticky: a later PUT of this id allocates nothing.
      const attempt: DelegationAttempt = {
        attemptId,
        state: 'cancelled',
        consumer,
        consumerGeneration: 0,
        consumedGeneration: null,
        createdAt: ++this.clock,
        updatedAt: this.clock
      }
      this.attempts.set(attemptId, { attempt, body: null })
      return attempt
    }
    if (!['succeeded', 'failed', 'timed_out', 'cancelled', 'lost'].includes(known.attempt.state)) {
      this.finish(attemptId, 'cancelled')
    }
    return this.require(attemptId).attempt
  }

  private require(attemptId: string): Stored {
    const stored = this.attempts.get(attemptId)
    if (!stored) {
      throw new CloudDelegationError(404, 'not_found', 'No such attempt.')
    }
    return stored
  }
}
