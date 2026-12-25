// Values never live here: only the outcome (a private file's path, or a match) is kept for the requester.
import { randomBytes } from 'node:crypto'
import { sameSecretRequestClaim } from './secret-request-claim'
import {
  SECRET_VERIFY_TRIES,
  type SecretRequestCard,
  type SecretRequestOutcome,
  type SecretRequestRespondState,
  type SecretRequestScope,
  type SecretRequestWaitResult
} from '../../shared/secret-requests/secret-request-contract'

/** Where a provided value goes; resolved at request time so a bad scope fails before anyone types. */
export type SecretRequestTarget =
  /** A bot's request names the project it was in when asking, so approval binds to that project. */
  | { scope: 'project' | 'bot'; projectId: string; keptIn: string }
  | { scope: 'once' }
  /** Compared with the value `orca secret set` sealed on this host; nothing is kept. */
  | { scope: 'verify' }
  /** Seals the answer as the value later verify requests for the name compare with. */
  | { scope: 'set' }

type Entry = {
  card: SecretRequestCard
  requester: string
  claim: string
  target: SecretRequestTarget
  outcome: SecretRequestOutcome | null
  answering: boolean
  waiters: Set<(outcome: SecretRequestOutcome) => void>
  expiry: ReturnType<typeof setTimeout>
  /** Runs while no wait is open: the requester is gone when it fires. */
  unattended?: ReturnType<typeof setTimeout>
  /** The request was withdrawn while its answer was delivered: a failed delivery closes it. */
  withdrawn?: boolean
}

export type SecretRequestDeliver = (
  card: SecretRequestCard,
  target: SecretRequestTarget,
  value: string
) => Promise<string>

/** The values verify requests compare with, sealed on this host. */
export type SecretRequestVerifyValues = {
  /** Whether `answer` equals the value sealed for `name`. */
  matches: (name: string, answer: string) => Promise<boolean>
  seal: (name: string, value: string) => Promise<void>
}

// A requester that comes back a little late still reads how its request ended.
const SETTLED_KEEP_MS = 2 * 60_000
// A live requester waits again at once after each slice, so a longer gap means it is gone.
export const SECRET_REQUEST_UNATTENDED_MS = 15_000
// Open cards per requester: a looping agent can't flood the desktop and the phone.
export const SECRET_REQUESTS_OPEN_PER_REQUESTER = 5
// Wrong verify answers per name, across requests, before new ones for it are refused.
const VERIFY_WRONG_LIMIT = 6
const VERIFY_WRONG_WINDOW_MS = 15 * 60_000

export class SecretRequestRegistry {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(cards: SecretRequestCard[]) => void>()
  private readonly wrongAnswers = new Map<string, number[]>()
  // Names with a comparison running, kept apart from entries so a settled entry's expiry can't drop one.
  private readonly comparing = new Set<string>()

  constructor(
    private readonly deliver: SecretRequestDeliver,
    private readonly verifyValues: SecretRequestVerifyValues,
    private readonly now: () => number = Date.now
  ) {}

  create(input: {
    name: string
    why: string
    target: SecretRequestTarget
    ttlMs: number
    /** Who asks, for the open-card cap: the caller's own workspace and session. */
    requester: string
    askedFrom?: string
  }): {
    requestId: string
    claim: string
    expiresAt: number
  } {
    const requestId = `sr_${randomBytes(12).toString('hex')}`
    const claim = randomBytes(24).toString('hex')
    const createdAt = this.now()
    const expiresAt = createdAt + input.ttlMs
    const verify = input.target.scope === 'verify'
    const open = [...this.entries.values()].filter(
      (entry) => entry.outcome === null && entry.requester === input.requester
    )
    if (open.length >= SECRET_REQUESTS_OPEN_PER_REQUESTER) {
      throw new Error('secret_request_too_many')
    }
    if (verify) {
      this.admitVerify(input.name)
    }
    const scope: SecretRequestScope =
      input.target.scope === 'verify' || input.target.scope === 'set' ? 'once' : input.target.scope
    const entry: Entry = {
      card: {
        id: requestId,
        name: input.name,
        why: input.why,
        scope,
        keptIn:
          input.target.scope === 'project' || input.target.scope === 'bot'
            ? input.target.keptIn
            : null,
        ...(input.askedFrom ? { askedFrom: input.askedFrom } : {}),
        ...(verify ? { verify: { triesLeft: SECRET_VERIFY_TRIES } } : {}),
        ...(input.target.scope === 'set' ? { setsVerifyValue: true as const } : {}),
        createdAt,
        expiresAt
      },
      claim,
      requester: input.requester,
      target: input.target,
      outcome: null,
      answering: false,
      waiters: new Set(),
      expiry: setTimeout(() => this.settle(requestId, { state: 'expired' }), input.ttlMs)
    }
    entry.expiry.unref?.()
    this.entries.set(requestId, entry)
    this.watchRequester(entry)
    this.publish()
    return { requestId, claim, expiresAt }
  }

  /** Open requests, oldest first. */
  list(): SecretRequestCard[] {
    return (
      [...this.entries.values()]
        // A card stays up while its answer is handled, so a failed delivery can show its error in place.
        .filter((entry) => entry.outcome === null)
        .map((entry) => entry.card)
        .sort((a, b) => a.createdAt - b.createdAt)
    )
  }

  subscribe(listener: (cards: SecretRequestCard[]) => void): () => void {
    this.listeners.add(listener)
    listener(this.list())
    return () => this.listeners.delete(listener)
  }

  /** The requester's long wait: the outcome, or pending when `timeoutMs` or `signal` ends it first.
   *  An aborted wait means its requester is gone, so the request is withdrawn. */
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
      const done = (result: SecretRequestWaitResult, gone = false): void => {
        clearTimeout(timer)
        entry.waiters.delete(done)
        signal?.removeEventListener('abort', aborted)
        resolve(result)
        this.watchRequester(entry, gone)
      }
      const aborted = (): void => done({ state: 'pending' }, true)
      const timer = setTimeout(() => done({ state: 'pending' }), timeoutMs)
      timer.unref?.()
      clearTimeout(entry.unattended)
      entry.waiters.add(done)
      signal?.addEventListener('abort', aborted, { once: true })
      // A requester that left before this wait began never fires 'abort'.
      if (signal?.aborted) {
        aborted()
      }
    })
  }

  cancel(requestId: string, claim: string): void {
    this.withdraw(this.claimed(requestId, claim))
  }

  private withdraw(entry: Entry): void {
    // A delivery runs on: it may have sealed the value already, so it settles as provided. A
    // comparison reads its outcome after the await, so a verify request can end meanwhile.
    if (entry.answering && !entry.card.verify) {
      entry.withdrawn = true
      return
    }
    this.settle(entry.card.id, { state: 'cancelled' })
  }

  /** Withdraws the request unless its requester waits on it again soon; at once, with no timer, when `gone`. */
  private watchRequester(entry: Entry, gone = false): void {
    clearTimeout(entry.unattended)
    if (entry.outcome || entry.waiters.size > 0) {
      return
    }
    if (gone) {
      return this.withdraw(entry)
    }
    entry.unattended = setTimeout(() => this.withdraw(entry), SECRET_REQUEST_UNATTENDED_MS)
    entry.unattended.unref?.()
  }

  async respond(
    requestId: string,
    response: { decision: 'provide'; value: string } | { decision: 'decline' }
  ): Promise<SecretRequestRespondState> {
    const entry = this.entries.get(requestId)
    if (entry?.answering && entry.card.verify && !entry.outcome) {
      throw new Error('secret_verify_busy')
    }
    if (!entry || entry.outcome || entry.answering) {
      throw new Error('secret_request_closed')
    }
    if (response.decision === 'decline') {
      this.settle(requestId, { state: 'declined' })
      return 'declined'
    }
    if (entry.card.verify) {
      return this.compare(requestId, entry, entry.card.verify.triesLeft, response.value)
    }
    // Claimed before the await, so a second answer, a cancel or the expiry can't run beside it.
    entry.answering = true
    clearTimeout(entry.expiry)
    this.publish()
    try {
      if (entry.target.scope === 'set') {
        await this.verifyValues.seal(entry.card.name, response.value)
        entry.answering = false
        this.settle(requestId, { state: 'set' })
        return 'set'
      }
      const file = await this.deliver(entry.card, entry.target, response.value)
      entry.answering = false
      this.settle(requestId, { state: 'provided', file })
      return 'provided'
    } catch (error) {
      entry.answering = false
      if (entry.withdrawn) {
        this.settle(requestId, { state: 'cancelled' })
        throw error
      }
      const left = Math.max(0, entry.card.expiresAt - this.now())
      entry.expiry = setTimeout(() => this.settle(requestId, { state: 'expired' }), left)
      entry.expiry.unref?.()
      // A requester that left while the answer was handled still withdraws the request.
      this.watchRequester(entry)
      this.publish()
      throw error
    }
  }

  private async compare(
    requestId: string,
    entry: Entry,
    triesLeft: number,
    answer: string
  ): Promise<SecretRequestRespondState> {
    entry.answering = true
    this.comparing.add(entry.card.name)
    let matched: boolean
    try {
      matched = await this.verifyValues.matches(entry.card.name, answer)
    } finally {
      entry.answering = false
      this.comparing.delete(entry.card.name)
    }
    // Counted even when the request ended meanwhile: cancelling must not reset the wrong-answer limit.
    if (!matched) {
      this.wrongAnswers.set(entry.card.name, [...this.recentWrong(entry.card.name), this.now()])
    }
    if (entry.outcome) {
      return entry.outcome.state
    }
    const tries = SECRET_VERIFY_TRIES - triesLeft + 1
    if (matched) {
      this.settle(requestId, { state: 'matched', tries })
      return 'matched'
    }
    if (triesLeft <= 1) {
      this.settle(requestId, { state: 'mismatched', tries })
      return 'mismatched'
    }
    entry.card = { ...entry.card, verify: { triesLeft: triesLeft - 1 } }
    this.publish()
    return 'retry'
  }

  private recentWrong(name: string): number[] {
    const since = this.now() - VERIFY_WRONG_WINDOW_MS
    return (this.wrongAnswers.get(name) ?? []).filter((at) => at > since)
  }

  /** One open verify request per name, and none after too many wrong answers for it. A comparison
   *  still running counts as open, so its answer is counted before another is admitted. */
  private admitVerify(name: string): void {
    const open =
      this.comparing.has(name) ||
      [...this.entries.values()].some(
        (entry) => entry.outcome === null && entry.card.verify && entry.card.name === name
      )
    if (open) {
      throw new Error('secret_verify_open')
    }
    const recent = this.recentWrong(name)
    this.wrongAnswers.set(name, recent)
    if (recent.length >= VERIFY_WRONG_LIMIT) {
      throw new Error('secret_verify_rate_limited')
    }
  }

  private claimed(requestId: string, claim: string): Entry {
    const entry = this.entries.get(requestId)
    if (!entry || !sameSecretRequestClaim(entry.claim, claim)) {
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
