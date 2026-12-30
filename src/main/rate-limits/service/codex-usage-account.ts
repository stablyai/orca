import type {
  CodexAccountSelectionTarget,
  NormalizedCodexAccountSelectionTarget
} from '#shared/agent-accounts/codex/codex-selection-lane'
import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import type { ActiveReadings } from './active-readings'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import type { CodexHomePathResolver } from './service-types'
import { applyStalePolicy } from './service-result-policy'
import { usageReadError } from './target-usage-read-error'
import { isCodexFullGateRecent } from './service-window-lifecycle'
import { nextReadingSource, type UsageReadingSource } from './usage-reading-source'

export function codexUsageProvenance(
  target: NormalizedCodexAccountSelectionTarget,
  codexHomePath: string | null
): string {
  const targetKey =
    target.runtime === 'wsl' ? `wsl:${target.wslDistro?.toLowerCase() ?? '__default__'}` : 'host'
  return codexHomePath ? `${targetKey}:managed:${codexHomePath}` : `${targetKey}:system`
}

export function missingWslCodexHomeReading(
  target: NormalizedCodexAccountSelectionTarget
): ProviderRateLimits | null {
  if (target.runtime !== 'wsl') {
    return null
  }
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: `WSL Codex home unavailable for ${target.wslDistro ?? 'default distro'}`,
    status: 'error'
  }
}

/** A stopped distro leaves its last reading up under the reason, until that reading is too old. */
export function keepStoppedCodexReading(readings: ActiveReadings, stoppedReason?: string): void {
  const current = readings.current.codex
  if (stoppedReason && current && hasUsageData(current)) {
    readings.set('codex', applyStalePolicy(usageReadError('codex', stoppedReason), current))
  }
}

/** The selected Codex account: which home it is read from, and whether that home was skipped. */
export class CodexUsageAccount {
  target: NormalizedCodexAccountSelectionTarget = { runtime: 'host', wslDistro: null }
  generation = 0
  homePathResolver: CodexHomePathResolver | null = null
  readingSource: UsageReadingSource | undefined
  lastFullGate: {
    at: number
    generation: number
    target: NormalizedCodexAccountSelectionTarget
    reading: ProviderRateLimits | null
  } | null = null

  constructor(private readonly credentialWatcher: CredentialChangeWatcher) {}

  async resolveHome(target?: CodexAccountSelectionTarget): Promise<{
    skip: boolean
    homePath: string | null
    readingAccount?: UsageReadingAccount
    stoppedReason?: string
  }> {
    const resolution = await this.homePathResolver?.(target)
    if (!resolution) {
      return { skip: false, homePath: null }
    }
    return resolution.kind === 'skip'
      ? { skip: true, homePath: null, stoppedReason: resolution.stoppedReason }
      : {
          skip: false,
          homePath: resolution.codexHomePath,
          readingAccount: resolution.readingAccount
        }
  }

  gateAt(limits: ProviderRateLimits | null, now: number): number | undefined {
    return isCodexFullGateRecent(this.lastFullGate, this.generation, this.target, limits, now)
      ? this.lastFullGate?.at
      : undefined
  }

  rememberReadingSource(
    target: NormalizedCodexAccountSelectionTarget,
    home: string | null,
    provenance: string | null
  ): void {
    this.readingSource = nextReadingSource(this.readingSource, target, home, provenance)
  }

  forgetObservations(): void {
    this.readingSource = undefined
    this.credentialWatcher.clear('codex')
  }
}
