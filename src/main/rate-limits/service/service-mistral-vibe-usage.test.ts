import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { RateLimitService } from './rate-limit-service'

it('does not restart a joined explicit refresh after service shutdown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-vibe-stop-'))
  installFakeAppEnvironment({ getPath: () => root })
  vi.stubEnv('GROK_HOME', root)
  const service = new RateLimitService()
  const reading = {
    provider: 'mistral-vibe' as const,
    status: 'ok' as const,
    session: null,
    weekly: null,
    error: null,
    updatedAt: 1
  }
  const held = Promise.withResolvers<void>()
  let aborted = false
  let restarted = false
  try {
    service.setMistralVibeUsageSource({ accountId: () => null, read: async () => reading })
    await service.refreshMistralVibe()
    service.setMistralVibeUsageSource({
      accountId: () => null,
      read: async (signal) => {
        await held.promise
        aborted = signal.aborted
        signal.throwIfAborted()
        return reading
      }
    })
    const pending = service.refreshMistralVibe()
    const joined = service.refreshMistralVibe()
    service.stop()
    service.setMistralVibeUsageSource({
      accountId: () => null,
      read: async () => {
        restarted = true
        return { ...reading, updatedAt: 2 }
      }
    })
    held.resolve()
    await pending
    expect((await joined).mistralVibe?.updatedAt).toBe(1)
    expect(aborted).toBe(true)
    expect(restarted).toBe(false)
    await service.refreshMistralVibe()
    expect(restarted).toBe(false)
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'mistral-vibe' ? 'enabled' : 'disabled'
    )
    service.start({ fetchImmediately: false })
    expect((await service.refreshMistralVibe()).mistralVibe?.updatedAt).toBe(2)
    expect(restarted).toBe(true)
  } finally {
    held.resolve()
    service.stop()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('retries an explicit refresh that joined a read cancelled by disabling the provider', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-vibe-refresh-'))
  installFakeAppEnvironment({ getPath: () => root })
  vi.stubEnv('GROK_HOME', root)
  const service = new RateLimitService()
  const reading = (updatedAt: number) => ({
    provider: 'mistral-vibe' as const,
    status: 'ok' as const,
    session: null,
    weekly: null,
    error: null,
    updatedAt
  })
  let release!: () => void
  let started!: () => void
  const began = new Promise<void>((resolve) => {
    started = resolve
  })
  try {
    service.setMistralVibeUsageSource({ accountId: () => null, read: async () => reading(1) })
    await service.refreshMistralVibe()
    service.setMistralVibeUsageSource({
      accountId: () => null,
      read: async (signal) => {
        started()
        await new Promise<void>((resolve) => {
          release = resolve
        })
        signal.throwIfAborted()
        return reading(2)
      }
    })
    const pending = service.refreshMistralVibe()
    await began
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'mistral-vibe' ? 'disabled' : 'enabled'
    )
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setMistralVibeUsageSource({ accountId: () => null, read: async () => reading(3) })
    const joined = service.refreshMistralVibe()
    release()
    await pending
    expect((await joined).mistralVibe).toMatchObject({ status: 'ok', updatedAt: 3 })
  } finally {
    service.stop()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('withholds cached system usage when the selected account cannot be read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-vibe-meter-'))
  installFakeAppEnvironment({ getPath: () => root })
  vi.stubEnv('GROK_HOME', root)
  const service = new RateLimitService()
  try {
    const accounts = getManagedDataAccountService()
    service.setMistralVibeUsageSource({
      accountId: () => accounts.list('mistral-vibe').activeAccountId,
      read: async () => ({
        provider: 'mistral-vibe',
        status: 'ok',
        session: null,
        weekly: null,
        error: null,
        updatedAt: 1
      })
    })
    const cached = await service.refreshMistralVibe()
    expect(cached.mistralVibe?.usageMetadata?.authProvenance).toBe('system')
    const directory = join(root, 'managed-data-accounts', 'mistral-vibe')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'accounts.json'), '{')
    const snapshot = await service.getStateForAccountStream()
    expect(snapshot.rateLimits.mistralVibe).toBeNull()
    expect(snapshot.rateLimits.mistralVibeAuthConfigured).toBe(false)
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'mistral-vibe' ? 'disabled' : 'enabled'
    )
    expect((await service.refreshMistralVibe()).mistralVibe).toMatchObject({
      status: 'unavailable',
      session: null,
      weekly: null
    })
  } finally {
    service.stop()
    vi.unstubAllEnvs()
    await rm(root, { force: true, recursive: true })
  }
})
