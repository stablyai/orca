// Values never live here: only the outcome (a private file's path) is kept for the requester.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type {
  SecretRequestCard,
  SecretRequestOutcome,
  SecretRequestScope,
  SecretRequestWaitResult
} from '../../shared/secret-requests/secret-request-contract'

/** Where a provided value goes; resolved at request time so a bad scope fails before anyone types. */
export type SecretRequestTarget =
  | { scope: 'project'; projectId: string; keptIn: string }
  | { scope: 'bot'; botId: string; projectId: string; keptIn: string }
  | { scope: 'once' }

type Entry = {
  card: SecretRequestCard
  claim: string
  target: SecretRequestTarget
  outcome: SecretRequestOutcome | null
  answering: boolean
  waiters: Set<(outcome: SecretRequestOutcome) => void>
  expiry: ReturnType<typeof setTimeout>
}

export type SecretRequestDeliver = (
  card: SecretRequestCard,
  target: SecretRequestTarget,
  value: string
) => Promise<string>

// A requester that comes back a little late still reads how its request ended.
const SETTLED_KEEP_MS = 2 * 60_000

const sameClaim = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export class SecretRequestRegistry {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(cards: SecretRequestCard[]) => void>()

  constructor(
    private readonly deliver: SecretRequestDeliver,
    private readonly now: () => number = Date.now
  ) {}

  create(input: { name: string; why: string; target: SecretRequestTarget; ttlMs: number }): {
    requestId: string
    claim: string
    expiresAt: number
  } {
    const requestId = `sr_${randomBytes(12).toString('hex')}`
    const claim = randomBytes(24).toString('hex')
    const createdAt = this.now()
    const expiresAt = createdAt + input.ttlMs
    const scope: SecretRequestScope = input.target.scope
    const entry: Entry = {
      card: {
        id: requestId,
        name: input.name,
        why: input.why,
        scope,
        keptIn: input.target.scope === 'once' ? null : input.target.keptIn,
        createdAt,
        expiresAt
      },
      claim,
      target: input.target,
      outcome: null,
      answering: false,
      waiters: new Set(),
      expiry: setTimeout(() => this.settle(requestId, { state: 'expired' }), input.ttlMs)
    }
    entry.expiry.unref?.()
    this.entries.set(requestId, entry)
    this.publish()
    return { requestId, claim, expiresAt }
  }

  /** Open requests, oldest first. */
  list(): SecretRequestCard[] {
    return [...this.entries.values()]
      .filter((entry) => entry.outcome === null && !entry.answering)
      .map((entry) => entry.card)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  subscribe(listener: (cards: SecretRequestCard[]) => void): () => void {
    this.listeners.add(listener)
    listener(this.list())
    return () => this.listeners.delete(listener)
  }

  /** The requester's long wait: the outcome, or pending when `timeoutMs` or `signal` ends it first. */
  async wait(
    requestId: string,
    claim: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<SecretRequestWaitResult> {
    const entry = this.claimed(requestId, claim)
    if (entry.outcome) {
      return entry.outcome
    }
    return new Promise<SecretRequestWaitResult>((resolve) => {
      const done = (result: SecretRequestWaitResult): void => {
        clearTimeout(timer)
        entry.waiters.delete(done)
        signal?.removeEventListener('abort', aborted)
        resolve(result)
      }
      const aborted = (): void => done({ state: 'pending' })
      const timer = setTimeout(() => done({ state: 'pending' }), timeoutMs)
      timer.unref?.()
      entry.waiters.add(done)
      signal?.addEventListener('abort', aborted, { once: true })
    })
  }

  cancel(requestId: string, claim: string): void {
    if (this.claimed(requestId, claim).answering) {
      return
    }
    this.settle(requestId, { state: 'cancelled' })
  }

  async respond(
    requestId: string,
    response: { decision: 'provide'; value: string } | { decision: 'decline' }
  ): Promise<SecretRequestOutcome['state']> {
    const entry = this.entries.get(requestId)
    if (!entry || entry.outcome || entry.answering) {
      throw new Error('secret_request_closed')
    }
    if (response.decision === 'decline') {
      this.settle(requestId, { state: 'declined' })
      return 'declined'
    }
    // Claimed before the await, so a second answer, a cancel or the expiry can't run beside it.
    entry.answering = true
    clearTimeout(entry.expiry)
    this.publish()
    try {
      const file = await this.deliver(entry.card, entry.target, response.value)
      entry.answering = false
      this.settle(requestId, { state: 'provided', file })
      return 'provided'
    } catch (error) {
      entry.answering = false
      const left = entry.card.expiresAt - this.now()
      entry.expiry = setTimeout(
        () => this.settle(requestId, { state: 'expired' }),
        Math.max(0, left)
      )
      entry.expiry.unref?.()
      this.publish()
      throw error
    }
  }

  private claimed(requestId: string, claim: string): Entry {
    const entry = this.entries.get(requestId)
    if (!entry || !sameClaim(entry.claim, claim)) {
      throw new Error('secret_request_not_found')
    }
    return entry
  }

  private settle(requestId: string, outcome: SecretRequestOutcome): void {
    const entry = this.entries.get(requestId)
    if (!entry || entry.outcome) {
      return
    }
    entry.outcome = outcome
    clearTimeout(entry.expiry)
    for (const waiter of entry.waiters) {
      waiter(outcome)
    }
    const forget = setTimeout(() => this.entries.delete(requestId), SETTLED_KEEP_MS)
    forget.unref?.()
    this.publish()
  }

  private publish(): void {
    const cards = this.list()
    for (const listener of this.listeners) {
      listener(cards)
    }
  }
}
