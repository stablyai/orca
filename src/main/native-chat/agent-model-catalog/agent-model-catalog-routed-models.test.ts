import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import {
  normalizeAgentModelRouteSources,
  normalizeAgentModelRoutes,
  routesFromLiveModels
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import {
  applyStructuredAgentSessionModelCatalog,
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionSeedCatalog } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import type { AgentModelCatalogService } from './agent-model-catalog-service-contract'

const [splashSource] = normalizeAgentModelRouteSources([
  {
    id: 'omlx-splash',
    label: 'oMLX Splash',
    baseUrl: 'http://127.0.0.1:8000',
    agents: ['opencode', 'pi', 'claude', 'codex', 'hermes'],
    command: '/opt/omlx-agent {agent} --route-model={model}',
    models: ['NemoChonk-Nano-95B']
  }
])

const routeSettings = {
  agentModelRoutes: normalizeAgentModelRoutes(
    routesFromLiveModels([{ source: splashSource!, models: [{ id: 'NemoChonk-Nano-95B' }] }])
  )
}

vi.mock('../../agent-launch/model-routes/agent-model-route-store', () => ({
  agentModelRouteSettings: () => routeSettings,
  agentModelRouteLiveSync: () => ({
    liveModels: async () => new Set(['NemoChonk-Nano-95B']),
    lastLiveModels: () => new Set(['NemoChonk-Nano-95B'])
  })
}))

import { withRoutedModelsInCatalog } from './agent-model-catalog-routed-models'

function stubService(
  handlers: Partial<
    Pick<AgentModelCatalogService, 'snapshot' | 'prepareSaved' | 'read' | 'demandAndRead'>
  >
): AgentModelCatalogService {
  const unknown: AgentSessionModelCatalogResult = { origin: 'unknown' }
  return {
    captureRead: () => {
      const controller = new AbortController()
      return { current: () => true, signal: controller.signal, retirement: 0, controller }
    },
    snapshot: handlers.snapshot ?? (() => unknown),
    demand: async () => {},
    prepareSaved: handlers.prepareSaved ?? (async () => unknown),
    captureSource: () => () => true,
    retireContext: () => {},
    peek: () => null,
    providerStarted: () => {},
    read: handlers.read ?? (async () => unknown),
    demandAndRead: handlers.demandAndRead ?? (async () => unknown),
    recordLiveListing: () => {},
    prewarm: async () => {},
    stop: async () => {}
  }
}

describe('withRoutedModelsInCatalog', () => {
  it('preserves unknown on passive/in-progress reads so OpenCode and Pi are not locked to local routes', async () => {
    const catalog = withRoutedModelsInCatalog(
      stubService({
        snapshot: () => ({ origin: 'unknown' }),
        prepareSaved: async () => ({ origin: 'unknown' }),
        read: async () => ({ origin: 'unknown' }),
        demandAndRead: async () => ({ origin: 'unknown', listingInProgress: true })
      })
    )

    for (const agent of ['opencode', 'pi'] as const) {
      expect(catalog.snapshot({ agent })).toEqual({ origin: 'unknown' })
      expect(await catalog.prepareSaved({ agent })).toEqual({ origin: 'unknown' })
      expect(await catalog.read({ agent, savedOnly: true })).toEqual({ origin: 'unknown' })
      expect(await catalog.read({ agent, verifiedOnly: true })).toEqual({ origin: 'unknown' })
      expect(await catalog.read({ agent })).toEqual({ origin: 'unknown' })
      expect(await catalog.demandAndRead({ agent })).toEqual({
        origin: 'unknown',
        listingInProgress: true
      })
    }
  })

  it('keeps local routed models available when a waited or settled listing ends unknown', async () => {
    const catalog = withRoutedModelsInCatalog(
      stubService({
        read: async () => ({ origin: 'unknown' }),
        demandAndRead: async () => ({ origin: 'unknown' })
      })
    )

    const waited = await catalog.read({ agent: 'hermes', waitForListing: true })
    expect(waited.origin).toBe('probe')
    expect(waited.origin === 'unknown' ? [] : waited.models.map((m) => m.id)).toEqual([
      'NemoChonk-Nano-95B'
    ])

    const settled = await catalog.demandAndRead({ agent: 'opencode' })
    expect(settled.origin).toBe('probe')
    expect(settled.origin === 'unknown' ? [] : settled.models.map((m) => m.id)).toEqual([
      'omlx-splash/NemoChonk-Nano-95B'
    ])
  })

  it('merges full OpenCode and Pi catalogs with local routes and allows new-chat upgrade after cold options read', async () => {
    const openCodeProbe: AgentSessionModelCatalogResult = {
      origin: 'probe',
      fetchedAt: 100,
      models: [
        { id: 'opencode/big-pickle', label: 'opencode/Big Pickle', isDefault: false, efforts: [] },
        { id: 'zai-coding-plan/glm-5.3', label: 'GLM 5.3', isDefault: false, efforts: [] }
      ]
    }
    const piProbe: AgentSessionModelCatalogResult = {
      origin: 'probe',
      fetchedAt: 100,
      models: [
        {
          id: 'anthropic/claude-opus-5-5',
          label: 'Claude Opus 5.5',
          isDefault: false,
          efforts: []
        },
        { id: 'kimi-coding/k3', label: 'K3', isDefault: false, efforts: [] }
      ]
    }

    const catalog = withRoutedModelsInCatalog(
      stubService({
        read: async (params) => {
          if (params.savedOnly) {
            return { origin: 'unknown' }
          }
          return params.agent === 'opencode' ? openCodeProbe : piProbe
        }
      })
    )

    for (const [agent, expected] of [
      [
        'opencode',
        ['opencode/big-pickle', 'zai-coding-plan/glm-5.3', 'omlx-splash/NemoChonk-Nano-95B']
      ],
      ['pi', ['anthropic/claude-opus-5-5', 'kimi-coding/k3', 'omlx-splash/NemoChonk-Nano-95B']]
    ] as const) {
      const restingInventory = await catalog.read({ agent, savedOnly: true })
      expect(restingInventory.origin).toBe('unknown')

      const seed = structuredAgentSessionSeedCatalog(agent)!
      const initial = createStructuredAgentSessionOptionState(agent, seed)
      const afterOptions = applyStructuredAgentSessionOptions(
        initial,
        seed,
        {
          models: [],
          ...(restingInventory.origin === 'unknown' ? { modelsKnown: false as const } : {}),
          current: {}
        },
        { newLaunch: true }
      )
      const fullCatalog = await catalog.read({ agent, waitForListing: true })
      const afterCatalog = applyStructuredAgentSessionModelCatalog(
        afterOptions,
        seed,
        fullCatalog,
        {
          newLaunch: true
        }
      )

      expect(afterCatalog.catalog?.models.map((m) => m.id)).toEqual(expected)
    }
  })
})
