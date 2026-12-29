import {
  getCodebuddyAuthDir,
  readCodebuddyCredentials
} from '../providers/codebuddy/codebuddy-credentials'
import type { ActiveReadings } from './active-readings'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { isWithinRefetchLimit, type FailureBackoff } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import type { ProviderUsageGate } from './provider-usage-gate'
import { applyStalePolicy, withFetchingStatus } from './service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult
} from './service-sibling-provider-result'

type Request = 'poll' | 'resume' | 'watch' | 'user'

/** Keep slow meter requests off the shared usage queue. */
export class CodebuddyLane {
  private running: Promise<void> | null = null
  private queued: Exclude<Request, 'poll'> | null = null
  private waiting: PromiseWithResolvers<void> | null = null
  private rejectedDigest: string | null = null
  private lastAttempt = 0
  private account: string | null = null

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      cycles: FetchCycles
      readings: ActiveReadings
      credentialWatcher: CredentialChangeWatcher
      backoff: FailureBackoff
      isStopped: () => boolean
      onSettled: () => void
    }
  ) {}

  fetch(request: Request = 'poll'): Promise<void> {
    if (this.deps.isStopped()) {
      return Promise.resolve()
    }
    if (this.running) {
      if (request === 'poll') {
        return this.running
      }
      // An explicit request in this batch keeps its rejected-login retry permission.
      if (!this.queued || (request !== 'resume' && this.queued !== 'user')) {
        this.queued = request
      }
      this.waiting ??= Promise.withResolvers<void>()
      return this.waiting.promise
    }
    const previous = this.deps.readings.current.codebuddy
    if (
      (request === 'poll' || request === 'resume') &&
      previous &&
      (previous.status === 'error'
        ? !this.deps.backoff.retryDue('codebuddy', Date.now())
        : isWithinRefetchLimit(this.lastAttempt))
    ) {
      return Promise.resolve()
    }
    const running = this.deps.cycles
      .run((signal) => this.read(request, signal))
      .then(() => {})
      .finally(() => {
        if (this.running !== running) {
          return
        }
        this.running = null
        const queued = this.queued
        const waiting = this.waiting
        this.queued = null
        this.waiting = null
        if (queued && waiting) {
          waiting.resolve(this.fetch(queued))
        }
        this.deps.onSettled()
      })
    this.running = running
    return running
  }

  stop(): void {
    this.running = null
    this.queued = null
    this.waiting?.resolve()
    this.waiting = null
  }

  private async read(request: Request, stopSignal: AbortSignal, retry = true): Promise<void> {
    const { gate, readings, credentialWatcher, backoff } = this.deps
    // A disabled provider must never spend the host credential, even on an explicit request;
    // the gate signal also discards results from reads that a disable transition interrupts.
    if (!gate.isEnabled('codebuddy')) {
      return
    }
    const signal = gate.fetchSignal('codebuddy', stopSignal)
    const previous = readings.current.codebuddy
    await credentialWatcher.watchHost('codebuddy', 'host', getCodebuddyAuthDir(), signal)
    if (signal.aborted) {
      return
    }
    const credentials = await readCodebuddyCredentials()
    if (
      signal.aborted ||
      (request !== 'user' &&
        credentials.status === 'ok' &&
        credentials.digest === this.rejectedDigest)
    ) {
      return
    }
    // A different login must never inherit the last account's cached credits.
    const account =
      credentials.status === 'ok'
        ? JSON.stringify([credentials.credentials.domain, credentials.credentials.uid])
        : null
    const cached = account && account === this.account ? previous : null
    readings.update({ ...readings.current, codebuddy: withFetchingStatus(cached, 'codebuddy') })
    const settled = await settleSiblingProviderFetch(
      import('../providers/codebuddy/codebuddy-fetcher').then(({ fetchCodebuddyWithCredentials }) =>
        fetchCodebuddyWithCredentials(credentials, signal)
      )
    )
    if (signal.aborted || !gate.isEnabled('codebuddy')) {
      return
    }
    if (credentials.status === 'ok') {
      const current = await readCodebuddyCredentials()
      if (signal.aborted || !gate.isEnabled('codebuddy')) {
        return
      }
      if (current.status !== 'ok' || current.digest !== credentials.digest) {
        this.account = null
        this.lastAttempt = 0
        gate.clearSuspendedReading('codebuddy')
        const enabled = gate.isEnabled('codebuddy')
        readings.set('codebuddy', enabled ? null : providerDisabledUsageSnapshot('codebuddy'))
        if (retry && enabled && !this.queued) {
          await this.read('watch', stopSignal, false)
        }
        return
      }
    }
    const fresh = settleSiblingProviderResult('codebuddy', settled)
    this.account = account
    this.lastAttempt = Date.now()
    backoff.lastRetryAt.codebuddy = this.lastAttempt
    // Keep watching while healthy: a CLI login switch must invalidate the settled balance.
    backoff.trackWatched('codebuddy', fresh, { keepWatcherOnSuccess: true })
    this.rejectedDigest =
      fresh.usageMetadata?.failureKind === 'stale-token' && credentials.status === 'ok'
        ? credentials.digest
        : null
    readings.update({ ...readings.current, codebuddy: applyStalePolicy(fresh, cached) })
  }
}
