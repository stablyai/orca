import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createRateLimitServiceParts } from './rate-limit-service-parts'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

it('keeps system and managed quota results on the account that requested them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-vibe-cycle-'))
  installFakeAppEnvironment({ getPath: () => root })
  vi.stubEnv('GROK_HOME', root)
  const {
    vibe: service,
    readings,
    gate,
    lifecycle
  } = createRateLimitServiceParts({
    networkProxySettings: () => undefined
  })
  function begin() {
    const cycle = service.startCycle(new AbortController().signal)
    const beforeFetch = readings.current.mistralVibe
    const signal = gate.signal('mistral-vibe')
    return {
      ...cycle,
      resolve: (value: ProviderRateLimits) =>
        cycle.resolve({ status: 'fulfilled', value }, beforeFetch, signal)
    }
  }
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
    service.setSource({
      ownsDefault: false,
      accountId: () => accountId,
      read: async () => {
        reads += 1
        return held.promise
      }
    })
    const system = begin()
    expect(system.managed).toBe(false)
    expect(system.task).toBeUndefined()
    expect(reads).toBe(0)
    expect(system.resolve(reading)).toMatchObject(reading)

    accountId = 'synthetic-managed'
    service.invalidate()
    expect(system.resolve(reading)).toBeNull()
    const managed = begin()
    expect(managed.managed).toBe(true)
    expect(reads).toBe(1)
    held.resolve({ ...reading, updatedAt: 2 })
    await managed.task
    expect(managed.resolve(reading)).toMatchObject({
      updatedAt: 2,
      usageMetadata: { authProvenance: 'synthetic-managed' }
    })

    const late = Promise.withResolvers<ProviderRateLimits>()
    service.setSource({
      ownsDefault: false,
      accountId: () => accountId,
      read: () => late.promise
    })
    const pending = begin()
    accountId = null
    service.invalidate()
    late.resolve({ ...reading, updatedAt: 3 })
    await pending.task
    expect(service.mistralVibeSnapshot().mistralVibe).toBeNull()
    expect(pending.resolve(reading)).toBeNull()
    expect(begin().resolve(reading)).toMatchObject(reading)
  } finally {
    held.resolve(reading)
    lifecycle.stop()
    vi.unstubAllEnvs()
    await rm(root, { force: true, recursive: true })
  }
})
