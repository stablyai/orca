import type { ActiveReadings } from './active-readings'
import { raceDeadline } from './antigravity-target-usage-read'
import type { FetchCycles } from './fetch-cycles'
import { GATED_PROVIDER_STATE_SLOTS, type ProviderUsageGate } from './provider-usage-gate'
import {
  matchesClaudeQueueScope,
  mergeQueuedFullFetch,
  mergeQueuedGatedFetch,
  requeueFullFetchOnGenerationChange,
  type ClaudeQueueScope,
  type FullFetchOptions,
  type QueuedFullFetch,
  type QueuedGatedFetch
} from './service-claude-freshness'
import type { InactiveClaudeCoordinatorState } from './service-inactive-claude-coordination'

type FetchCycle = (signal: AbortSignal) => Promise<void>
type GatedFetchOptions = FullFetchOptions & { allowDisabled?: boolean }
type GatedProvider = 'codex' | 'claude' | 'kimi' | 'grok'
type ForcedProvider = 'cursor' | 'copilot' | 'openCodeGo' | 'zcode' | 'deepSeek' | 'muse'

export type FetchCycleRunners = {
  full: (signal: AbortSignal, options?: FullFetchOptions) => Promise<void>
} & Record<GatedProvider, (signal: AbortSignal, options?: GatedFetchOptions) => Promise<void>> &
  Record<ForcedProvider, (signal: AbortSignal, options?: { force?: boolean }) => Promise<void>>

type QueuedFetches = { full: QueuedFullFetch | null } & Record<GatedProvider, QueuedGatedFetch> &
  Record<ForcedProvider, boolean>

const FORCED_PROVIDERS = ['cursor', 'copilot', 'openCodeGo', 'zcode', 'deepSeek', 'muse'] as const

// Why 8 min: two process starts may take 2 min each, before Keychain and network waits.
const CYCLE_LIMIT_MS = 8 * 60_000
const CYCLE_LIMIT_ERROR = 'Usage refresh took too long. Try again.'

const nothingQueued = (): QueuedFetches => ({
  full: null,
  codex: false,
  claude: false,
  kimi: false,
  grok: false,
  cursor: false,
  copilot: false,
  openCodeGo: false,
  zcode: false,
  deepSeek: false,
  muse: false
})

/** Runs one read at a time for every provider but Antigravity, and holds what was asked for meanwhile. */
export class SharedFetchQueue {
  isFetching = false
  // A thrown cycle saves no reading to pace the next automatic refresh.
  threwAt = 0
  private queued = nothingQueued()
  private missingKimiQueued = false
  private idleWaiters: { resolve: () => void; reject: (reason: unknown) => void }[] = []

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      cycles: FetchCycles
      runners: FetchCycleRunners
      coord: InactiveClaudeCoordinatorState
      claudeScope: () => ClaudeQueueScope
      isWatched: () => boolean
      isMissingKimiDue: () => boolean
      onSettled: () => void
    }
  ) {}

  runFull(options: FullFetchOptions): Promise<void> {
    return this.run((signal) => this.deps.runners.full(signal, options))
  }

  /** Joins the full read that follows the running one. */
  queueFull(options: FullFetchOptions): Promise<void> {
    const q = this.queued.full
    this.queued.full = mergeQueuedFullFetch(q, options, this.deps.claudeScope(), Date.now())
    return this.waitForIdle()
  }

  queueFullIfNone(): void {
    this.queued.full ??= { force: false }
  }

  requeueFull(options: FullFetchOptions | undefined, claudeGenerationChanged: boolean): void {
    this.queued.full = requeueFullFetchOnGenerationChange(
      this.queued.full,
      options,
      this.deps.claudeScope(),
      claudeGenerationChanged
    )
  }

  fetchCodex(options?: GatedFetchOptions): Promise<void> {
    return this.fetchGated('codex', options, options)
  }

  fetchKimi(options?: GatedFetchOptions): Promise<void> {
    return this.fetchGated('kimi', options, options)
  }

  fetchGrok(options?: GatedFetchOptions): Promise<void> {
    return this.fetchGated('grok', options, options)
  }

  fetchClaude(options?: GatedFetchOptions): Promise<void> {
    const requestedAt = options?.requestedAt ?? (options?.force ? Date.now() : undefined)
    const o = { force: false, explicit: false, allowDisabled: false, ...options, requestedAt }
    return this.fetchGated('claude', o, options)
  }

  fetchForced(provider: ForcedProvider): Promise<void> {
    if (this.isFetching) {
      this.queued[provider] = true
      return this.waitForIdle()
    }
    return this.run((signal) => this.deps.runners[provider](signal, { force: true }))
  }

  async fetchMissingKimi(): Promise<void> {
    if (!this.deps.gate.isEnabled('kimi')) {
      return
    }
    if (this.isFetching) {
      this.missingKimiQueued = true
      return
    }
    return this.run((signal) => this.deps.runners.kimi(signal))
  }

  dropMissingKimi(): void {
    this.missingKimiQueued = false
  }

  fetchMuse(): Promise<void> {
    return this.fetchForced('muse')
  }

  dropQueued(provider: 'claude' | 'codex' | 'muse'): void {
    this.queued[provider] = false
  }

  clear(): void {
    this.queued = nothingQueued()
    this.missingKimiQueued = false
  }

  releaseWaiters(): void {
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const { resolve } of waiters) {
      resolve()
    }
  }

  private isIdle(): boolean {
    return !this.isFetching && !Object.values(this.queued).some(Boolean)
  }

  private waitForIdle(): Promise<void> {
    if (this.isIdle()) {
      return Promise.resolve()
    }
    // Explicit refresh waits for its queued follow-up cycle so loading cannot stop at the earlier poll.
    return new Promise((resolve, reject) => {
      this.idleWaiters.push({ resolve, reject })
    })
  }

  private fetchGated(
    provider: GatedProvider,
    cycleOptions: GatedFetchOptions | undefined,
    requested: GatedFetchOptions | undefined
  ): Promise<void> {
    if (this.isFetching) {
      if (requested?.force) {
        const scope = provider === 'claude' ? this.deps.claudeScope() : null
        const existing = this.queued[provider]
        this.queued[provider] = mergeQueuedGatedFetch(existing, requested, scope, Date.now())
        return this.waitForIdle()
      }
      return Promise.resolve()
    }
    return this.run((signal) => this.deps.runners[provider](signal, cycleOptions))
  }

  private async run(first: FetchCycle): Promise<void> {
    const { coord, cycles, onSettled } = this.deps
    this.isFetching = true
    coord.explicitRunId += 1
    try {
      let cycle: FetchCycle | null = first
      while (cycle) {
        const current = cycle
        const signal = await cycles.run((stop) => this.runWithinLimit(current, stop))
        if (signal.aborted) {
          break
        }
        // Re-read every flag after each cycle: a request can queue while any cycle runs.
        cycle = this.takeQueuedCycle()
      }
      this.threwAt = 0
    } catch (error) {
      this.threwAt = Date.now()
      const waiters = this.idleWaiters
      this.idleWaiters = []
      for (const { reject } of waiters) {
        reject(error)
      }
      throw error
    } finally {
      this.isFetching = false
      // A request queued after stop() or before a throw would otherwise strand its waiters.
      this.clear()
      this.releaseWaiters()
      onSettled()
    }
  }

  /** A read that never settles must not hold this lane until Orca restarts. */
  private async runWithinLimit(cycle: FetchCycle, stop: AbortSignal): Promise<void> {
    const limit = new AbortController()
    const timer = setTimeout(() => {
      limit.abort(new Error(CYCLE_LIMIT_ERROR))
      this.failFetchingReadings()
    }, CYCLE_LIMIT_MS)
    try {
      await raceDeadline(cycle(AbortSignal.any([stop, limit.signal])), limit.signal)
    } finally {
      clearTimeout(timer)
    }
  }

  private failFetchingReadings(): void {
    const { readings } = this.deps
    const next = { ...readings.current }
    for (const [provider, slot] of GATED_PROVIDER_STATE_SLOTS) {
      const reading = next[slot]
      // Antigravity's own lane may still be reading.
      if (provider !== 'antigravity' && reading?.status === 'fetching') {
        next[slot] = {
          ...reading,
          status: 'error',
          error: CYCLE_LIMIT_ERROR,
          updatedAt: Date.now()
        }
      }
    }
    readings.update(next)
  }

  private takeQueuedCycle(): FetchCycle | null {
    const { runners } = this.deps
    const { full, codex, claude, kimi, grok } = this.queued
    if (full) {
      this.queued.full = null
      if (full.force || full.explicit || !full.scheduled || this.deps.isWatched()) {
        this.queued.muse = false
        return (signal) => runners.full(signal, full)
      }
    }
    if (codex) {
      this.queued.codex = false
      return (signal) => runners.codex(signal, { allowDisabled: codex.allowDisabled })
    }
    if (claude) {
      this.queued.claude = false
      const isCurrent = matchesClaudeQueueScope(claude, this.deps.claudeScope())
      const options = isCurrent ? claude : { allowDisabled: false }
      return (signal) => runners.claude(signal, { force: true, ...options })
    }
    if (kimi) {
      this.queued.kimi = false
      this.missingKimiQueued = false
      return (signal) => runners.kimi(signal, { allowDisabled: kimi.allowDisabled })
    }
    if (grok) {
      this.queued.grok = false
      return (signal) => runners.grok(signal, { allowDisabled: grok.allowDisabled })
    }
    for (const provider of FORCED_PROVIDERS) {
      if (this.queued[provider]) {
        this.queued[provider] = false
        return (signal) => runners[provider](signal, { force: true })
      }
    }
    if (this.missingKimiQueued) {
      this.missingKimiQueued = false
      if (this.deps.isMissingKimiDue()) {
        return (signal) => runners.kimi(signal)
      }
    }
    return null
  }
}
