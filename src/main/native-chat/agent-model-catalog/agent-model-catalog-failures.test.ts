import { afterEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import { eventDeliveryRules } from '#shared/telemetry/telemetry-event-delivery-rules'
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

function captureRelistEvents() {
  const events: Record<string, unknown>[] = []
  vi.spyOn(telemetryClient, 'track').mockImplementation((name, props) => {
    if (name === 'model_catalog_relist') {
      expect(eventSchemas.model_catalog_relist.safeParse(props).success).toBe(true)
      events.push(props)
    }
    return true
  })
  return events
}

describe('explicit model catalog relist bypasses failure hold and emits one host event', () => {
  it('skips the active failure hold on relist while keeping plain reads held, and records exact failure and recovery outcomes', async () => {
    const events = captureRelistEvents()
    expect(eventDeliveryRules.model_catalog_relist).toEqual({ mode: 'single', maxPerDay: 20 })

    const now = 1_000_000
    const store = new AgentModelCatalogStore({ now: () => now })
    const behaviors: (() => Promise<AgentModelCatalogSuccess>)[] = [
      async () => {
        throw new AgentModelCatalogProbeError('/secret/path/agy exited 1: raw stderr', 'exit')
      },
      async () => {
        throw new AgentModelCatalogProbeError('agy timed out', 'timeout')
      },
      async () => {
        throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' })
      },
      async () => {
        throw new AgentModelCatalogProbeError('agy missing', 'spawn', true)
      },
      async () => testModels(['gemini-flash', 'gemini-pro'])
    ]
    let runs = 0
    const service = createAgentModelCatalogService({
      store,
      getConversation: () => undefined,
      getRecord: () => undefined,
      drivesRecord: () => true,
      resolveAccountHome: async () => ({ variable: 'HOME', path: '/test-home' }),
      probes: {
        antigravity: async () => {
          const next = behaviors[runs++]
          if (!next) {
            throw new Error('unexpected probe run')
          }
          return next()
        }
      }
    })
    try {
      // Initial plain read fails and starts the 30s failure hold; emits no relist event.
      expect(await service.read({ agent: 'antigravity', waitForListing: true })).toEqual({
        origin: 'unknown'
      })
      expect(runs).toBe(1)
      expect(events).toEqual([])

      // Plain read inside the failure hold does not re-probe and emits no relist event.
      expect(await service.read({ agent: 'antigravity', waitForListing: true })).toEqual({
        origin: 'unknown'
      })
      expect(runs).toBe(1)
      expect(events).toEqual([])

      // Explicit relists inside the hold each start a new probe and emit one schema-valid event.
      await service.read({ agent: 'antigravity', waitForListing: true, relist: true })
      await service.read({ agent: 'antigravity', waitForListing: true, relist: true })
      await service.read({ agent: 'antigravity', waitForListing: true, relist: true })
      const recovered = await service.read({
        agent: 'antigravity',
        waitForListing: true,
        relist: true
      })

      expect(runs).toBe(5)
      expect(recovered).toMatchObject({
        origin: 'probe',
        models: [
          expect.objectContaining({ id: 'gemini-flash' }),
          expect.objectContaining({ id: 'gemini-pro' })
        ]
      })
      await vi.waitFor(() => expect(events).toHaveLength(4))
      expect(events).toEqual([
        { agent_kind: 'antigravity', started: 'new', outcome: 'timeout' },
        { agent_kind: 'antigravity', started: 'new', outcome: 'not_signed_in' },
        { agent_kind: 'antigravity', started: 'new', outcome: 'cli_missing' },
        { agent_kind: 'antigravity', started: 'new', outcome: 'succeeded' }
      ])
    } finally {
      await service.stop()
    }
  })

  it('records joined when a second relist joins a running listing and none when no listing starts', async () => {
    const events = captureRelistEvents()
    const store = new AgentModelCatalogStore()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let runs = 0
    const service = createAgentModelCatalogService({
      store,
      getConversation: () => undefined,
      getRecord: () => undefined,
      drivesRecord: () => true,
      resolveAccountHome: async () => ({ variable: 'HOME', path: '/test-home' }),
      probes: {
        codex: async () => {
          runs++
          started.resolve()
          await release.promise
          return testModels(['gpt-5'])
        }
      }
    })
    try {
      const first = service.read({ agent: 'codex', waitForListing: true, relist: true })
      await started.promise
      const second = service.read({ agent: 'codex', waitForListing: true, relist: true })
      release.resolve()
      await Promise.all([first, second])

      // Custom/unprobed agent maps to other and reports started = none without leaking its id.
      await service.read({ agent: 'custom-private-agent', waitForListing: true, relist: true })

      // demandAndRead with relist emits once, not twice.
      await service.demandAndRead({ agent: 'codex', relist: true })

      await vi.waitFor(() => expect(events).toHaveLength(4))
      expect(runs).toBe(2)
      expect(events).toEqual([
        { agent_kind: 'codex', started: 'new', outcome: 'succeeded' },
        { agent_kind: 'codex', started: 'joined', outcome: 'succeeded' },
        { agent_kind: 'other', started: 'none', outcome: 'not_started' },
        { agent_kind: 'codex', started: 'new', outcome: 'succeeded' }
      ])
    } finally {
      release.resolve()
      await service.stop()
    }
  })
})
