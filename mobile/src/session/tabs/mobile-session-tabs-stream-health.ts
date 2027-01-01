import { trackHostRequest } from '../../query/host-request-stall'
import { sessionTabsListRead } from './mobile-session-tab-read-operations'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import type {
  MobileSessionTabsStreamHealthOptions,
  RequestCohort,
  RequestOwner,
  SessionTabsApplyOutcome,
  SessionTabsStreamSource,
  StreamHealth,
  StreamSubscription
} from './mobile-session-tabs-stream-health-types'

export type { SessionTabsApplyOutcome, SessionTabsStreamSource }

/** How long a new stream may stay silent before the list is asked for beside it. */
const FIRST_EVENT_WAIT_MS = 1_000

type FirstEventWait = {
  timer: ReturnType<typeof setTimeout>
  asked: Promise<void> | null
  resolve: () => void
}

export class MobileSessionTabsStreamHealth<Result, Tab> {
  private readonly inFlight = new Map<string, RequestCohort>()
  private generation: number
  private barrier = 0
  private subscriptionEpoch = 0
  private requirementRevision = 0
  private satisfiedRevision = 0
  private applicationRevision = 0
  private health: StreamHealth = 'probing'
  private snapshotSeen = false
  private reconciliationActive = false
  private disposed = false
  private firstEvent: FirstEventWait | null = null

  constructor(private readonly options: MobileSessionTabsStreamHealthOptions<Result, Tab>) {
    this.generation = this.readGeneration()
    this.applicationRevision = this.readApplicationRevision()
  }

  requestReconciliation(source?: 'after-activation'): Promise<void> {
    this.syncGeneration()
    if (source === 'after-activation') {
      // Back needs a fresh list, but its own deadline governs retries on a live stream.
      this.barrier += 1
      return this.startCurrentRequest()
    }
    this.requirementRevision += 1
    return this.listAfterFirstEvent()
  }

  ensureReconciliation(): Promise<void> {
    this.syncGeneration()
    if (this.requirementRevision <= this.satisfiedRevision) {
      this.requirementRevision += 1
    }
    return this.listAfterFirstEvent()
  }

  requestPendingRecovery(): Promise<void> {
    if (!this.options.hasRecoveryNeed()) {
      return Promise.resolve()
    }
    return this.requestReconciliation()
  }

  retryReconciliation(): Promise<void> {
    this.syncGeneration()
    const currentRequest = this.inFlight.get(`${this.generation}:${this.barrier}`)
    if (currentRequest?.retry) {
      return currentRequest.promise
    }
    this.requirementRevision += 1
    this.barrier += currentRequest ? 1 : 0
    return this.startCurrentRequest(true)
  }

  poll(): Promise<void> | null {
    this.syncGeneration()
    if (!this.reconciliationActive) {
      return null
    }
    const recoveryNeeded = this.options.hasRecoveryNeed()
    if (this.health === 'live') {
      if (!recoveryNeeded && this.requirementRevision <= this.satisfiedRevision) {
        return null
      }
      const currentRequest = this.inFlight.get(`${this.generation}:${this.barrier}`)
      if (currentRequest) {
        return currentRequest.promise
      }
      if (recoveryNeeded && this.options.allowRecoveryPoll?.() === false) {
        return null
      }
      // A live-stream recovery poll must not leave an unsatisfied requirement after its need clears.
      if (recoveryNeeded && this.requirementRevision <= this.satisfiedRevision) {
        return this.startCurrentRequest()
      }
    }
    return this.ensureReconciliation()
  }

  setReconciliationActive(active: boolean): void {
    this.reconciliationActive = active
  }

  beginSubscription(): StreamSubscription {
    this.syncGeneration()
    const epoch = ++this.subscriptionEpoch
    this.invalidateStream('probing')
    this.endFirstEventWait()
    this.firstEvent = {
      timer: setTimeout(() => this.endFirstEventWait(), FIRST_EVENT_WAIT_MS),
      asked: null,
      resolve: () => {}
    }
    return {
      listener: (payload) => {
        if (this.disposed || epoch !== this.subscriptionEpoch) {
          return
        }
        this.handleStreamPayload(payload)
        this.endFirstEventWait()
      },
      cancel: () => {
        if (epoch === this.subscriptionEpoch) {
          this.subscriptionEpoch += 1
          this.invalidateStream('degraded')
          this.endFirstEventWait()
        }
      }
    }
  }

  isCertified(): boolean {
    this.syncGeneration()
    return this.health === 'live'
  }

  dispose(): void {
    this.disposed = true
    this.subscriptionEpoch += 1
    this.endFirstEventWait()
  }

  /** A stream's first snapshot always asks for the list that confirms it, so a new stream's readers wait for that one. */
  private listAfterFirstEvent(): Promise<void> {
    const wait = this.firstEvent
    if (!wait) {
      return this.startCurrentRequest()
    }
    wait.asked ??= new Promise((resolve) => {
      wait.resolve = resolve
    })
    return wait.asked
  }

  private endFirstEventWait(): void {
    const wait = this.firstEvent
    if (!wait) {
      return
    }
    this.firstEvent = null
    clearTimeout(wait.timer)
    if (wait.asked) {
      const unmet = this.requirementRevision > this.satisfiedRevision
      void (unmet ? this.startCurrentRequest() : Promise.resolve()).then(wait.resolve)
    }
  }

  private handleStreamPayload(payload: unknown): void {
    this.syncGeneration()
    if (!payload || typeof payload !== 'object') {
      return
    }
    const event = payload as Result & { type?: string }
    if (event.type === 'snapshot') {
      this.invalidateStream('probing')
      this.snapshotSeen = true
      this.applyCurrent(event, 'stream')
      this.startCurrentRequest()
      return
    }
    if (event.type === 'updated') {
      const capturedRequirement = this.requirementRevision
      const ownerGeneration = this.generation
      const outcome = this.applyCurrent(event, 'stream')
      if (!outcome.accepted || !this.isCurrentGeneration(ownerGeneration)) {
        return
      }
      this.health = 'live'
      this.satisfiedRevision = Math.max(this.satisfiedRevision, capturedRequirement)
      this.startTrailingRequest()
      return
    }
    if (event.type === 'error' || event.type === 'end') {
      this.invalidateStream('degraded')
      this.startCurrentRequest()
    }
  }

  private applyCurrent(
    result: Result,
    source: SessionTabsStreamSource,
    listFence?: number,
    effectsOf = source
  ): SessionTabsApplyOutcome<Tab> {
    const generation = this.generation
    const outcome = this.options.apply(result, source, listFence, (streamed) => {
      this.applyCurrent(result, source, listFence, streamed ? 'stream' : source)
    })
    if (!outcome.accepted || !this.isCurrentGeneration(generation)) {
      return { accepted: false }
    }
    this.applicationRevision =
      outcome.applicationRevision === undefined
        ? this.applicationRevision + 1
        : Math.max(this.applicationRevision, outcome.applicationRevision)
    this.options.consumeAccepted(result, outcome.effectiveTabs, effectsOf)
    return outcome
  }

  private invalidateStream(health: Exclude<StreamHealth, 'live'>): void {
    this.barrier += 1
    this.health = health
    this.snapshotSeen = false
    this.requirementRevision += 1
  }

  private startCurrentRequest(retry = false): Promise<void> {
    if (this.disposed || !this.reconciliationActive) {
      return Promise.resolve()
    }
    const key = `${this.generation}:${this.barrier}`
    const shared = this.inFlight.get(key)
    if (shared) {
      return shared.promise
    }
    let resolveRequest!: () => void
    const promise = new Promise<void>((resolve) => {
      resolveRequest = resolve
    })
    const cohort = { promise, resolve: resolveRequest, retry }
    this.inFlight.set(key, cohort)
    this.runCohortRequest(key, cohort)
    return promise
  }

  private runCohortRequest(key: string, cohort: RequestCohort): void {
    const owner: RequestOwner = {
      generation: this.generation,
      barrier: this.barrier,
      requirement: this.requirementRevision,
      applicationRevision: this.readApplicationRevision(),
      listFence: this.options.captureListFence?.()
    }
    const finish = (canDrain: boolean): void => {
      if (
        canDrain &&
        this.inFlight.get(key) === cohort &&
        key === `${this.generation}:${this.barrier}` &&
        this.reconciliationActive &&
        this.requirementRevision > this.satisfiedRevision
      ) {
        this.runCohortRequest(key, cohort)
        return
      }
      if (this.inFlight.get(key) === cohort) {
        this.inFlight.delete(key)
      }
      cohort.resolve()
    }
    void this.runRequest(owner).then(finish, () => finish(false))
  }

  private async runRequest(owner: RequestOwner): Promise<boolean> {
    try {
      this.options.onFetchStarted?.()
      const response = await trackHostRequest(
        this.options.client,
        sessionTabsListRead.request(this.options.client, {
          worktree: this.options.scope
        })
      )
      if (!this.isCurrentGeneration(owner.generation)) {
        return false
      }
      if (!response.ok) {
        if (owner.barrier === this.barrier) {
          this.options.onFetchFailed?.(response as RpcFailure)
        }
        return false
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot's shape is the owner's type parameter, which no module-level reader can name.
      const result = sessionTabsListRead.interpret(response) as Result
      if (
        owner.barrier !== this.barrier ||
        (owner.applicationRevision !== this.readApplicationRevision() &&
          !this.options.canApplyConcurrentList?.(result))
      ) {
        // Sender metadata orders by its own revision even when the tab list is superseded.
        this.options.observeListResult?.(result, owner.listFence)
        return false
      }
      this.options.onFetchSucceeded?.(result)
      const outcome = this.applyCurrent(result, 'list', owner.listFence)
      if (!outcome.accepted || !this.isCurrentGeneration(owner.generation)) {
        return false
      }
      this.satisfiedRevision = Math.max(this.satisfiedRevision, owner.requirement)
      if (this.snapshotSeen) {
        this.health = 'live'
      }
      return true
    } catch (error) {
      if (this.isCurrentGeneration(owner.generation) && owner.barrier === this.barrier) {
        this.options.onFetchErrored?.(error)
      }
      return false
    }
  }

  private startTrailingRequest(): void {
    if (
      !this.disposed &&
      this.reconciliationActive &&
      this.requirementRevision > this.satisfiedRevision &&
      !this.inFlight.has(`${this.generation}:${this.barrier}`)
    ) {
      void this.startCurrentRequest()
    }
  }

  private syncGeneration(): void {
    if (this.disposed) {
      return
    }
    const generation = this.readGeneration()
    if (generation === this.generation) {
      return
    }
    this.generation = generation
    this.invalidateStream('probing')
  }

  private isCurrentGeneration(generation: number): boolean {
    return !this.disposed && generation === this.generation && generation === this.readGeneration()
  }

  private readGeneration(): number {
    return this.options.client.getGeneration?.() ?? 0
  }

  private readApplicationRevision(): number {
    return Math.max(this.applicationRevision, this.options.getApplicationRevision?.() ?? 0)
  }
}
