import type {
  AntigravityTargetUsageRead,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import type { AntigravityFetchLane } from './antigravity-fetch-lane'
import {
  AntigravityTargetUsageCoordinator,
  antigravityTargetUsageReadError,
  executeAntigravityTargetUsageRead,
  resolveNormalizedAntigravityTargetKey
} from './antigravity-target-usage-read'
import type { AntigravityUsageAccounts } from './antigravity-usage-accounts'
import type { ExternalUsageService } from './external-usage-service'
import { shouldSkipAutomatedFetch } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'

const ANTIGRAVITY_TARGET_KEY_RESOLVE_TIMEOUT_MS = 10_000

/** A WSL distro's Antigravity reading; never switches this desktop's fetch target or publishes state. */
export class AntigravityTargetUsage {
  private readonly reads = new AntigravityTargetUsageCoordinator()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      lane: AntigravityFetchLane
      accounts: AntigravityUsageAccounts
      externalUsage?: ExternalUsageService
      isStopped: () => boolean
      isDue: (now: number) => boolean
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  abortAll(): void {
    this.reads.abortAll()
  }

  /** A WSL distro's Antigravity reading on its own lane; never switches this desktop's fetch target or publishes state. */
  async read(
    target: RateLimitRuntimeTarget,
    explicit = false
  ): Promise<AntigravityTargetUsageRead> {
    const { gate, isStopped } = this.deps
    if (target.runtime === 'wsl' && process.platform !== 'win32') {
      return {
        reading: antigravityTargetUsageReadError(new Error('WSL is not available on this device.')),
        accounts: []
      }
    }
    const providerSignal = gate.signal('antigravity')
    const isStoppedOrDisabled = (): boolean =>
      isStopped() || providerSignal.aborted || !gate.isEnabled('antigravity')
    if (isStoppedOrDisabled()) {
      return { reading: null, accounts: [] }
    }
    const resolveSignal = AbortSignal.any([
      AbortSignal.timeout(ANTIGRAVITY_TARGET_KEY_RESOLVE_TIMEOUT_MS),
      providerSignal
    ])
    const targetKey = await resolveNormalizedAntigravityTargetKey(target, resolveSignal)
    if (isStoppedOrDisabled()) {
      return { reading: null, accounts: [] }
    }
    const readNative = (): Promise<AntigravityTargetUsageRead> =>
      this.readNative(target, targetKey, explicit, providerSignal, isStoppedOrDisabled)
    const external = this.deps.externalUsage
    return external?.hasAnyExternal('antigravity')
      ? external.antigravity.readTargetUsage(readNative, {
          force: explicit,
          signal: providerSignal
        })
      : readNative()
  }

  private readNative(
    target: RateLimitRuntimeTarget,
    targetKey: string,
    explicit: boolean,
    providerSignal: AbortSignal,
    isStoppedOrDisabled: () => boolean
  ): Promise<AntigravityTargetUsageRead> {
    const { lane, readings, isDue } = this.deps
    return this.reads.run(targetKey, explicit, (flightSignal) =>
      executeAntigravityTargetUsageRead(
        {
          target,
          targetKey,
          explicit,
          providerSignal,
          isStoppedOrDisabled,
          getLiveFetchTarget: () => this.deps.accounts.target,
          getLiveGeneration: () => this.deps.accounts.generation,
          isLiveLaneFetching: () => lane.isFetching,
          waitForLiveLaneIdle: () => lane.waitForIdle(),
          shouldRefreshLiveLaneNow: () =>
            !shouldSkipAutomatedFetch('antigravity', readings.current.antigravity) &&
            isDue(Date.now()),
          fetchLiveLane: (force) => lane.fetch({ force, allowDisabled: false }),
          readLiveLaneSnapshot: () => ({
            reading: readings.current.antigravity,
            accounts: this.deps.accounts.list
          }),
          recorder: this.deps.accounts.recorder,
          networkProxySettings: this.deps.networkProxySettings()
        },
        flightSignal
      )
    )
  }
}
