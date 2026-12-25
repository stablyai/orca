/** Claude and Codex usage on a host whose desktop owns the accounts (a WSL host): no poller runs
 *  here, so a chat waiting out a usage limit reads its own selected account, and only when asked. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HostAccountLaunchEnv } from '../../../../shared/agent-launch/startup/host-account-launch-env'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { fetchActiveClaudeRateLimits } from '../../../rate-limits/providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../../../rate-limits/providers/codex/codex-fetcher'
import { isRetryAfterActive } from '../../../rate-limits/service/failure-backoff'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { MIN_REFETCH_MS } from '../../../rate-limits/service/service-claude-freshness'
import {
  nextReadingSource,
  type UsageReadingSource
} from '../../../rate-limits/service/usage-reading-source'

type Provider = 'claude' | 'codex'
type Slot = {
  source: UsageReadingSource
  limits: ProviderRateLimits | null
  requestedAt?: number
  reading: boolean
}

const READ_TIMEOUT_MS = 60_000

export class DesktopManagedAccountUsage implements Pick<
  RateLimitService,
  'usageReadingAccount' | 'usageReading' | 'requestUsageReading'
> {
  private readonly slots: Partial<Record<Provider, Slot>> = {}

  constructor(
    private readonly launchEnv: () => HostAccountLaunchEnv | null,
    private readonly networkProxySettings: () => NetworkProxySettings
  ) {}

  usageReadingAccount(provider: Provider): UsageReadingSource | null {
    return this.slot(provider)?.source ?? null
  }

  usageReading(provider: Provider): ProviderRateLimits | null {
    return this.slot(provider)?.limits ?? null
  }

  requestUsageReading(provider: Provider, options: { notWithinMs?: number } = {}): boolean {
    const env = this.launchEnv()
    const slot = this.slot(provider)
    // The desktop's "Check Claude usage" switch covers this host too.
    if (!env || !slot || slot.reading || (provider === 'claude' && !env.readsClaudeUsage)) {
      return false
    }
    const failed = slot.limits !== null && slot.limits.status !== 'ok'
    const notWithinMs = Math.max(options.notWithinMs ?? 0, failed ? MIN_REFETCH_MS : 0)
    const sinceLast = Date.now() - (slot.requestedAt ?? Number.NEGATIVE_INFINITY)
    if (sinceLast < notWithinMs || isRetryAfterActive(slot.limits)) {
      return false
    }
    slot.requestedAt = Date.now()
    slot.reading = true
    void this.read(provider, slot.source.home, env)
      .then((limits) => {
        slot.limits = limits
      })
      .catch((error: unknown) => {
        console.warn(`[accounts] Could not read ${provider} usage for a waiting chat:`, error)
      })
      .finally(() => {
        slot.reading = false
      })
    return true
  }

  private slot(provider: Provider): Slot | null {
    const env = this.launchEnv()
    if (!env) {
      return null
    }
    const home =
      provider === 'claude'
        ? (env.claude.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'))
        : (env.terminal.CODEX_HOME ?? getSystemCodexHomePath())
    const current = this.slots[provider]
    const source = nextReadingSource(current?.source, { runtime: 'host' }, home, 'desktop-managed')
    if (!source || source === current?.source) {
      return current ?? null
    }
    return (this.slots[provider] = { source, limits: null, reading: false })
  }

  private read(
    provider: Provider,
    home: string,
    env: HostAccountLaunchEnv
  ): Promise<ProviderRateLimits> {
    const networkProxySettings = this.networkProxySettings()
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    return provider === 'codex'
      ? fetchCodexRateLimits({ codexHomePath: home, networkProxySettings, signal })
      : fetchActiveClaudeRateLimits({
          authPreparation: {
            configDir: home,
            envPatch: env.claude,
            provenance: env.claude.CLAUDE_CONFIG_DIR ? 'desktop-managed' : 'system'
          },
          includeResetGrants: false,
          networkProxySettings,
          signal
        })
  }
}
