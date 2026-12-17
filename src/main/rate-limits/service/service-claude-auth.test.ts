import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'

const home = resolve('selected')
const auth: ClaudeRuntimeAuthPreparation = {
  configDir: home,
  envPatch: { CLAUDE_CONFIG_DIR: home },
  provenance: 'profile:personal',
  readingAccount: { accountId: 'personal', runtime: 'host', wslDistro: null }
}
const event = { configDir: home, fiveHour: { used_percentage: 32 }, sevenDay: null }
const service = () => {
  vi.stubEnv('HOME', getAppEnvironment().getPath('userData'))
  const limits = new RateLimitService()
  limits.setClaudeOAuthUsageEnabledResolver(() => true)
  limits.start({ fetchImmediately: false })
  return limits
}

afterEach(() => {
  vi.unstubAllEnvs()
})

it('keeps partial status-line windows for the selected home while initial auth is pending', async () => {
  const limits = service()
  const ready = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
  limits.setClaudeAuthPreparationResolver(() => ready.promise)
  limits.setReadingsStore(
    new UsageReadingsStore(join(getAppEnvironment().getPath('userData'), 'usage.json'))
  )
  try {
    limits.ingestLiveClaudeRateLimits(event)
    limits.ingestLiveClaudeRateLimits({
      ...event,
      configDir: resolve('other'),
      fiveHour: { used_percentage: 98 }
    })
    limits.ingestLiveClaudeRateLimits({
      ...event,
      fiveHour: null,
      sevenDay: { used_percentage: 17 }
    })
    ready.resolve(auth)
    expect((await limits.getState()).claude).toMatchObject({
      session: { usedPercent: 32 },
      weekly: { usedPercent: 17 },
      usageMetadata: { source: 'live-session', readingAccount: { accountId: 'personal' } }
    })
    const { series } = await limits.getUsageReadings()
    expect(Object.values(series).find((item) => item.windowMinutes === 300)?.points[0]?.[1]).toBe(
      32
    )
  } finally {
    limits.stop()
  }
})

it('drops a queued receipt after an account switch even when the folder is reused', async () => {
  const limits = service()
  const ready = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
  limits.setClaudeAuthPreparationResolver(() => ready.promise)
  try {
    limits.ingestLiveClaudeRateLimits(event)
    await limits.refreshForClaudeAccountChange('personal', { runtime: 'host' }, { skipFetch: true })
    ready.resolve(auth)
    expect((await limits.getState()).claude).toBeNull()
  } finally {
    limits.stop()
  }
})
