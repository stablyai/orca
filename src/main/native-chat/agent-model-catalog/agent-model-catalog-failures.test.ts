import { afterEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import {
  AgentModelCatalogFailures,
  AgentModelCatalogListingStoppedError,
  agentModelCatalogProbeUnavailability
} from './agent-model-catalog-failures'
import { AgentModelCatalogListingWaiters } from './agent-model-catalog-listing-waiters'
import { refreshAgentModelCatalogListing, type InFlightListing } from './agent-model-catalog-lister'
import { AgentModelCatalogProbeError } from './agent-model-catalog-probe-runner'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'
import { AgentSessionPreSpawnError } from '../agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  withMissingProviderExecutable,
  withProviderSpawnAbsence
} from '../../provider-process/provider-executable-missing'
import { setActiveSink } from '../../observability/tracer'
import { publishSystemResume, publishSystemSuspend } from '../../power/system-power-lifecycle'
import * as telemetryClient from '../../telemetry/client'

function captureDiscoverySpans(): unknown[] {
  const records: unknown[] = []
  setActiveSink({
    push(record) {
      records.push(record)
    },
    flush() {},
    close() {}
  })
  return records
}

function runListing(
  listModels: () => Promise<never>,
  failed = vi.fn(),
  budget?: Parameters<typeof refreshAgentModelCatalogListing>[0]['budget']
) {
  const refreshes = new Map<string, InFlightListing>()
  const listingWaiters = new AgentModelCatalogListingWaiters(
    () => null,
    () => false
  )
  return {
    failed,
    promise: refreshAgentModelCatalogListing({
      fingerprint: 'fp-1',
      agent: 'opencode',
      listModels,
      maxTargets: 4,
      targetDue: () => false,
      targetAttempted: () => {},
      budget,
      refreshes,
      listingWaiters,
      failed,
      writeSuccess: () => null
    })
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setActiveSink(null)
})

describe('agentModelCatalogProbeUnavailability and discovery spans (#46415)', () => {
  it('maps executableMissing probe errors and spawn missing-executable errors to cliMissing without misclassifying missing folders or pre-spawn checks', () => {
    const probeMissing = new AgentModelCatalogProbeError('mimo could not start', 'spawn', true)
    const probeOtherSpawn = new AgentModelCatalogProbeError('spawn EACCES', 'spawn', false)
    const acpMissing = withMissingProviderExecutable(new Error('spawn opencode ENOENT'))
    const folderMissing = withProviderSpawnAbsence(
      new Error('spawn opencode ENOENT'),
      'launchFolder'
    )
    const preSpawnMissing = new AgentSessionPreSpawnError('codex is not installed', {
      reason: 'cliMissing'
    })

    expect(agentModelCatalogProbeUnavailability(probeMissing)).toEqual({ reason: 'cliMissing' })
    expect(agentModelCatalogProbeUnavailability(acpMissing)).toEqual({ reason: 'cliMissing' })
    expect(agentModelCatalogProbeUnavailability(probeOtherSpawn)).toBeNull()
    expect(agentModelCatalogProbeUnavailability(folderMissing)).toBeNull()
    expect(agentModelCatalogProbeUnavailability(preSpawnMissing)).toBeNull()

    const failures = new AgentModelCatalogFailures(() => 1_000)
    failures.probeFailed('fp-missing', 'mimo-code', probeMissing)
    expect(failures.get('fp-missing')).toMatchObject({
      agent: 'mimo-code',
      unavailable: { reason: 'cliMissing' }
    })
  })

  it('closes stopped, retired, and cliMissing discovery spans cleanly while still failing spans on unexpected errors', async () => {
    const stoppedSpans = captureDiscoverySpans()
    const stopped = runListing(() =>
      Promise.reject(new AgentModelCatalogListingStoppedError('folderless probe skipped'))
    )
    await stopped.promise
    expect(stopped.failed).not.toHaveBeenCalled()
    expect(stoppedSpans).toEqual([
      expect.objectContaining({
        name: 'agentModelCatalog.discovery',
        exit: { _tag: 'Success' }
      })
    ])

    const missingSpans = captureDiscoverySpans()
    const missing = runListing(() =>
      Promise.reject(withMissingProviderExecutable(new Error('spawn opencode ENOENT')))
    )
    await missing.promise
    expect(missing.failed).toHaveBeenCalledTimes(1)
    expect(missingSpans).toEqual([
      expect.objectContaining({
        name: 'agentModelCatalog.discovery',
        attributes: expect.objectContaining({
          agent: 'opencode',
          unavailable: 'cliMissing'
        }),
        exit: { _tag: 'Success' }
      })
    ])

    const unexpectedSpans = captureDiscoverySpans()
    const unexpected = runListing(() => Promise.reject(new Error('malformed model JSON')))
    await unexpected.promise
    expect(unexpected.failed).toHaveBeenCalledTimes(1)
    expect(unexpectedSpans).toEqual([
      expect.objectContaining({
        name: 'agentModelCatalog.discovery',
        exit: expect.objectContaining({
          _tag: 'Failure'
        })
      })
    ])

    const retiredSpans = captureDiscoverySpans()
    const lifetime = new AbortController()
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<never>()
    const retired = runListing(
      () => {
        started.resolve()
        return gate.promise
      },
      vi.fn(),
      { lifetime: lifetime.signal }
    )
    await started.promise
    lifetime.abort()
    gate.reject(new Error('late error after shutdown'))
    await retired.promise
    await new Promise((resolve) => setImmediate(resolve))
    expect(retired.failed).not.toHaveBeenCalled()
    expect(retiredSpans).toEqual([
      expect.objectContaining({
        name: 'agentModelCatalog.discovery',
        exit: { _tag: 'Success' }
      })
    ])
  })
})

const testModels = (ids: string[]): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))
})

function createRelistHarness(
  probes: NonNullable<Parameters<typeof createAgentModelCatalogService>[0]['probes']>
) {
  const events: Record<string, unknown>[] = []
  vi.spyOn(telemetryClient, 'track').mockImplementation((name, props) => {
    if (name === 'model_catalog_relist') {
      expect(eventSchemas.model_catalog_relist.safeParse(props).success).toBe(true)
      events.push(props)
    }
    return true
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'HOME', path: '/test-home' }),
    probes
  })
  return { events, service }
}

describe('model_catalog_relist regressions', () => {
  it('prevents Retry telemetry from missing held unavailable failures or counting healthy refreshes', async () => {
    let runs = 0
    const { events, service } = createRelistHarness({
      antigravity: async () => {
        const error = [
          new AgentModelCatalogProbeError('agy exited 1', 'exit'),
          new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' }),
          new AgentModelCatalogProbeError('agy missing', 'spawn', true)
        ][runs++]
        if (error) {
          throw error
        }
        return testModels(['gemini-flash'])
      }
    })
    try {
      const read = { agent: 'antigravity', waitForListing: true } as const
      expect(await service.read(read)).toEqual({ origin: 'unknown' })
      expect(await service.read(read)).toEqual({ origin: 'unknown' })
      await service.read({ ...read, relist: true })
      await service.read({ ...read, relist: true })
      expect(await service.read({ ...read, relist: true })).toMatchObject({ origin: 'probe' })
      await service.read({ ...read, relist: true })

      expect(runs).toBe(5)
      expect(events).toEqual([
        { agent_kind: 'antigravity', outcome: 'not_signed_in', after_timeout: false },
        { agent_kind: 'antigravity', outcome: 'cli_missing', after_timeout: false },
        { agent_kind: 'antigravity', outcome: 'succeeded', after_timeout: false }
      ])
    } finally {
      await service.stop()
    }
  })

  it('prevents saved rows from reporting succeeded on failed or stopped relists while counting early fresh rows', async () => {
    const lateFinish = Promise.withResolvers<void>()
    let codexRuns = 0
    let opencodeRuns = 0
    let claudeMissing = false
    let claudeRuns = 0
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { events, service } = createRelistHarness({
      codex: async () => {
        const run = ++codexRuns
        if (run === 1) {
          return testModels(['gpt-5'])
        }
        if (run === 4) {
          throw new AgentModelCatalogListingStoppedError('launch gate stopped listing')
        }
        throw new AgentModelCatalogProbeError('codex exited 1', 'exit')
      },
      opencode: async (_home, options) => {
        if (++opencodeRuns === 2) {
          options?.publish?.({ ...testModels(['opencode-partial']), complete: false })
          await lateFinish.promise
          return testModels(['opencode-full'])
        }
        throw new AgentModelCatalogProbeError('opencode exited 1', 'exit')
      },
      claude: Object.assign(async () => testModels([]), {
        resolve: async () => {
          const command = claudeMissing ? 'claude' : '/opt/claude'
          return {
            inputStamp: `s-${command}`,
            identity: { command },
            run: async () => {
              if (claudeMissing) {
                throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
              }
              if (++claudeRuns === 1) {
                return testModels(['claude-saved'])
              }
              await lateFinish.promise
              return testModels(['claude-new'])
            }
          }
        }
      })
    })
    try {
      const codexRead = { agent: 'codex', waitForListing: true } as const
      await service.read(codexRead)
      await service.read({ ...codexRead, relist: true })
      expect(await service.read({ ...codexRead, relist: true })).toMatchObject({ origin: 'probe' })
      expect(await service.read({ ...codexRead, relist: true })).toMatchObject({ origin: 'probe' })

      const opencodeRead = { agent: 'opencode', waitForListing: true } as const
      await service.read(opencodeRead)
      expect(await service.read({ ...opencodeRead, relist: true })).toMatchObject({
        origin: 'probe',
        listingInProgress: true
      })

      const claudeRead = { agent: 'claude', waitForListing: true } as const
      await service.read(claudeRead)
      now += 10
      claudeMissing = true
      await service.read({ ...claudeRead, relist: true })
      now += 10
      claudeMissing = false
      expect(await service.read({ ...claudeRead, relist: true })).toMatchObject({
        origin: 'probe',
        listingInProgress: true
      })

      expect(events).toEqual([
        { agent_kind: 'codex', outcome: 'failed', after_timeout: false },
        { agent_kind: 'codex', outcome: 'unfinished', after_timeout: false },
        { agent_kind: 'opencode', outcome: 'succeeded', after_timeout: false },
        { agent_kind: 'claude-code', outcome: 'unfinished', after_timeout: false }
      ])
    } finally {
      lateFinish.resolve()
      await service.stop()
    }
  })

  it('ends a hung listing at 60 s, aborts its signal, and lets Retry start a new listing with after_timeout telemetry', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    const hung = Promise.withResolvers<AgentModelCatalogSuccess>()
    let firstSignal: AbortSignal | undefined
    let runs = 0
    const { events, service } = createRelistHarness({
      antigravity: async (_home, options) => {
        if (++runs === 1) {
          firstSignal = options?.signal
          return hung.promise
        }
        return testModels(['gemini-flash'])
      }
    })
    try {
      const read = { agent: 'antigravity', waitForListing: true } as const
      const first = service.read(read)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await first).toEqual({
        origin: 'unknown',
        listingInProgress: true,
        waitExpired: true
      })
      expect(firstSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      const second = service.read(read)
      await vi.advanceTimersByTimeAsync(29_998)
      expect(firstSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(await second).toEqual({ origin: 'unknown' })
      expect(firstSignal?.aborted).toBe(true)
      expect(await service.read(read)).toEqual({ origin: 'unknown' })
      expect(runs).toBe(1)

      expect(await service.read({ ...read, relist: true })).toMatchObject({ origin: 'probe' })
      expect(runs).toBe(2)
      expect(events).toEqual([
        { agent_kind: 'antigravity', outcome: 'succeeded', after_timeout: true }
      ])
    } finally {
      hung.reject(new Error('late error after timeout'))
      await service.stop()
    }
  })

  it('keeps listing past 60 s when the machine sleeps, and lists the models after wake', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    const pending = Promise.withResolvers<AgentModelCatalogSuccess>()
    let signal: AbortSignal | undefined
    const { service } = createRelistHarness({
      antigravity: async (_home, options) => {
        signal = options?.signal
        return pending.promise
      }
    })
    try {
      const read = { agent: 'antigravity', waitForListing: true } as const
      const first = service.read(read)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(signal?.aborted).toBe(false)

      publishSystemSuspend()
      await vi.advanceTimersByTimeAsync(90_000)
      publishSystemResume()
      await first

      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(signal?.aborted).toBe(false)

      pending.resolve(testModels(['gemini-flash']))
      expect(await service.read(read)).toMatchObject({
        origin: 'probe',
        models: [expect.objectContaining({ id: 'gemini-flash' })]
      })
    } finally {
      publishSystemResume()
      pending.resolve(testModels(['gemini-flash']))
      await service.stop()
    }
  })

  it('marks round targets attempted when an effort check hangs to 60 s so reopen does not start a second listing', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    const hung = Promise.withResolvers<AgentModelCatalogSuccess>()
    let runs = 0
    const { service } = createRelistHarness({
      copilot: async (_home, options) => {
        runs += 1
        options?.publish?.({
          origin: 'probe',
          complete: false,
          models: [
            {
              id: 'claude-sonnet-4',
              label: 'claude-sonnet-4',
              isDefault: true,
              efforts: [],
              effortsKnown: false
            }
          ]
        })
        return hung.promise
      }
    })
    try {
      const read = {
        agent: 'copilot',
        selectedModel: 'claude-sonnet-4',
        waitForListing: true
      } as const
      expect(await service.read(read)).toMatchObject({
        origin: 'probe',
        listingInProgress: true,
        models: [expect.objectContaining({ id: 'claude-sonnet-4' })]
      })
      expect(runs).toBe(1)

      await vi.advanceTimersByTimeAsync(60_000)
      await vi.advanceTimersByTimeAsync(1_000)

      const reopened = await service.read(read)
      expect(reopened).toMatchObject({
        origin: 'probe',
        models: [expect.objectContaining({ id: 'claude-sonnet-4' })]
      })
      expect(reopened.listingInProgress).toBeFalsy()
      expect(runs).toBe(1)
    } finally {
      hung.reject(new Error('late error after timeout'))
      await service.stop()
    }
  })
})
