import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { RateLimitService } from './rate-limit-service'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

class CycleService extends RateLimitService {
  begin() {
    const cycle = this.startMistralVibeCycle(new AbortController().signal)
    const prepared = {
      previousState: this.state,
      providerSignals: this.providerUsageGate.captureAllSignals()
    }
    return {
      managed: cycle.managed,
      task: cycle.task,
      resolve: (value: ProviderRateLimits) =>
        cycle.resolve({ status: 'fulfilled', value }, prepared)
    }
  }

  snapshot() {
    return this.mistralVibeSnapshot().mistralVibe
  }
}

it('keeps system and managed quota results on the account that requested them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-vibe-cycle-'))
  installFakeAppEnvironment({ getPath: () => root })
  vi.stubEnv('GROK_HOME', root)
  const service = new CycleService()
  const reading: ProviderRateLimits = {
    provider: 'mistral-vibe',
    status: 'ok',
    session: null,
    weekly: null,
    error: null,
    updatedAt: 1
  }
  let accountId: string | null = null
  let reads = 0
  const held = Promise.withResolvers<ProviderRateLimits>()
  try {
    service.setMistralVibeUsageSource({
      ownsDefault: false,
      accountId: () => accountId,
      read: async () => {
        reads += 1
        return held.promise
      }
    })
    const system = service.begin()
    expect(system.managed).toBe(false)
    expect(system.task).toBeUndefined()
    expect(reads).toBe(0)
    expect(system.resolve(reading)).toMatchObject(reading)

    accountId = 'synthetic-managed'
    service.invalidateMistralVibeUsage()
    expect(system.resolve(reading)).toBeNull()
    const managed = service.begin()
    expect(managed.managed).toBe(true)
    expect(reads).toBe(1)
    held.resolve({ ...reading, updatedAt: 2 })
    await managed.task
    expect(managed.resolve(reading)).toMatchObject({
      updatedAt: 2,
      usageMetadata: { authProvenance: 'synthetic-managed' }
    })

    const late = Promise.withResolvers<ProviderRateLimits>()
    service.setMistralVibeUsageSource({
      ownsDefault: false,
      accountId: () => accountId,
      read: () => late.promise
    })
    const pending = service.begin()
    accountId = null
    service.invalidateMistralVibeUsage()
    late.resolve({ ...reading, updatedAt: 3 })
    await pending.task
    expect(service.snapshot()).toBeNull()
    expect(pending.resolve(reading)).toBeNull()
    expect(service.begin().resolve(reading)).toMatchObject(reading)
  } finally {
    held.resolve(reading)
    service.stop()
    vi.unstubAllEnvs()
    await rm(root, { force: true, recursive: true })
  }
})
