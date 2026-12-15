import { expect, it, onTestFinished, vi } from 'vitest'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const AGY_HOME = { variable: 'HOME', path: '/Users/tester' }

function listed(ids: string[]): AgentModelCatalogSuccess {
  return {
    origin: 'probe',
    complete: true,
    models: ids.map((id, index) => ({
      id,
      label: id,
      isDefault: index === 0,
      efforts: []
    }))
  }
}

function createAgyFixture(options?: {
  onResolveAccount?: (attempt: number) => Promise<typeof AGY_HOME>
  onProbe?: (attempt: number, signal?: AbortSignal) => Promise<AgentModelCatalogSuccess>
  workspaceMayOverrideDefaultModel?: () => Promise<boolean>
}) {
  const store = new AgentModelCatalogStore({ now: () => 10_000 })
  let accountResolves = 0
  let probes = 0
  let currentModels = ['gemini-3.1-pro', 'gemini-3-flash']
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => {
      const attempt = ++accountResolves
      if (options?.onResolveAccount) {
        return options.onResolveAccount(attempt)
      }
      return AGY_HOME
    },
    workspaceMayOverrideDefaultModel: options?.workspaceMayOverrideDefaultModel,
    probes: {
      antigravity: async (_home, opts) => {
        const attempt = ++probes
        if (options?.onProbe) {
          return options.onProbe(attempt, opts?.signal)
        }
        return listed(currentModels)
      }
    }
  })
  onTestFinished(() => service.stop())
  return {
    service,
    store,
    probeCount: () => probes,
    setModels: (next: string[]) => {
      currentModels = next
    }
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(new Error('aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

it('a single relist probes exactly once without self-invalidating', async () => {
  const fixture = createAgyFixture()
  const first = await fixture.service.read({ agent: 'antigravity', waitForListing: true })
  expect(first.origin !== 'unknown' && first.models.map((m) => m.id)).toEqual([
    'gemini-3.1-pro',
    'gemini-3-flash'
  ])
  expect(fixture.probeCount()).toBe(1)

  fixture.setModels(['gemini-3.1-pro', 'gemini-3-flash', 'gemini-4-neon'])
  const relisted = await fixture.service.read({
    agent: 'antigravity',
    relist: true,
    waitForListing: true
  })
  expect(relisted.origin !== 'unknown' && relisted.models.map((m) => m.id)).toEqual([
    'gemini-3.1-pro',
    'gemini-3-flash',
    'gemini-4-neon'
  ])
  expect(fixture.probeCount()).toBe(2)
})

it('supersedes a retired first demandAndRead instead of settling unknown', async () => {
  const probeGate = Promise.withResolvers<AgentModelCatalogSuccess>()
  const probeStarted = Promise.withResolvers<void>()
  const fixture = createAgyFixture({
    onResolveAccount: async (attempt) => {
      if (attempt === 1) {
        // Retire the agent mid-first-demand before inputsChecked resolves.
        await new Promise((resolve) => setTimeout(resolve, 10))
        fixture.store.expireAgent('antigravity')
      }
      return AGY_HOME
    },
    onProbe: async (_attempt, signal) => {
      probeStarted.resolve()
      return abortable(probeGate.promise, signal)
    }
  })

  // Mirrors structured-agent-session-catalog-reads.ts capturing an operation up front.
  const operation = fixture.service.captureRead({ agent: 'antigravity' })
  const demanded = await fixture.service.demandAndRead({
    agent: 'antigravity',
    operation,
    deadline: operation.deadline
  })
  expect(demanded.listingInProgress).toBe(true)
  await probeStarted.promise

  probeGate.resolve(listed(['gemini-4-neon', 'gemini-3-flash']))
  const followed = await fixture.service.read({ agent: 'antigravity', waitForListing: true })
  expect(followed.origin !== 'unknown' && followed.models.map((m) => m.id)).toEqual([
    'gemini-4-neon',
    'gemini-3-flash'
  ])
  expect(followed.listingInProgress).toBeUndefined()
  expect(fixture.probeCount()).toBe(1)
})

it('supersedes a fingerprint-invalidated waiting read even while projection is still pending', async () => {
  const projecting = Promise.withResolvers<boolean>()
  const firstProbe = Promise.withResolvers<AgentModelCatalogSuccess>()
  const secondProbe = Promise.withResolvers<AgentModelCatalogSuccess>()
  const firstStarted = Promise.withResolvers<void>()
  const secondStarted = Promise.withResolvers<void>()
  const fixture = createAgyFixture({
    workspaceMayOverrideDefaultModel: () => projecting.promise,
    onProbe: async (attempt, signal) => {
      if (attempt === 1) {
        firstStarted.resolve()
        return abortable(firstProbe.promise, signal)
      }
      secondStarted.resolve()
      return abortable(secondProbe.promise, signal)
    }
  })

  const operation = fixture.service.captureRead({
    agent: 'antigravity',
    workspacePath: '/workspace/demo',
    waitForListing: true
  })
  const waiting = fixture.service.read({
    agent: 'antigravity',
    workspacePath: '/workspace/demo',
    waitForListing: true,
    operation,
    deadline: operation.deadline
  })
  await firstStarted.promise

  // Fingerprint-only invalidation (forgetSeenRows does not move retirementRevision) while projecting is pending.
  const running = fixture.store.runningListings()
  const fingerprint = agentModelCatalogFingerprint({
    agent: 'antigravity',
    accountHome: AGY_HOME,
    wslDistro: null
  })
  fixture.store.forgetSeenRows([fingerprint], running)

  // Even with projecting still unresolved, the superseded refresh is fenced out of join immediately.
  await secondStarted.promise
  secondProbe.resolve(listed(['gemini-4-neon']))
  projecting.resolve(false)

  const result = await waiting
  expect(result.origin !== 'unknown' && result.models.map((m) => m.id)).toEqual(['gemini-4-neon'])
  expect(result.listingInProgress).toBeUndefined()
  expect(fixture.probeCount()).toBe(2)
})

it('preserves listingInProgress and waitExpired when superseded right at the deadline', async () => {
  const firstProbe = Promise.withResolvers<AgentModelCatalogSuccess>()
  const secondProbe = Promise.withResolvers<AgentModelCatalogSuccess>()
  const firstStarted = Promise.withResolvers<void>()
  const secondStarted = Promise.withResolvers<void>()
  const fixture = createAgyFixture({
    onProbe: async (attempt, signal) => {
      if (attempt === 1) {
        firstStarted.resolve()
        return abortable(firstProbe.promise, signal)
      }
      secondStarted.resolve()
      return abortable(secondProbe.promise, signal)
    }
  })

  let now = 50_000
  const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const deadline = now + 5_000
    const waiting = fixture.service.read({
      agent: 'antigravity',
      waitForListing: true,
      deadline
    })
    await firstStarted.promise
    // Advance clock to the deadline and retire the in-flight probe so wait wakes right at expiry.
    now = deadline
    fixture.store.expireAgent('antigravity')

    const result = await waiting
    expect(result.listingInProgress).toBe(true)
    expect(result.waitExpired).toBe(true)

    await secondStarted.promise
    secondProbe.resolve(listed(['gemini-4-neon']))
    const followed = await fixture.service.read({ agent: 'antigravity', waitForListing: true })
    expect(followed.origin !== 'unknown' && followed.models.map((m) => m.id)).toEqual([
      'gemini-4-neon'
    ])
  } finally {
    nowSpy.mockRestore()
  }
})
