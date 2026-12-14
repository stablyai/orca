import { describe, expect, it } from 'vitest'
import {
  normalizeAgentModelRouteSources,
  routesFromLiveModels,
  withAgentModelRouteModels
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { liveModelsFromAnswers } from './agent-model-route-live-sync'

// Rapid-MLX 2026-12: one MTP build served under its path and the alias qwen4-35b, one plain build.
const mtp = { method: 'mtp', runtime_state: 'active', configured: true }
const fields = { object: 'model', owned_by: 'rapid-mlx', is_moe: true }
const listed = {
  data: [
    { id: 'rapid-mlx/Qwen4-35B-A3B-4bit-MTP', created: 1, ...fields, speculative_decoding: mtp },
    { id: 'qwen4-35b', created: 2, ...fields, speculative_decoding: mtp },
    { id: 'qwen4-35b-a3b-4bit', created: 3, ...fields, speculative_decoding: null }
  ]
}
const residency = {
  models: [
    {
      id: 'rapid-mlx/Qwen4-35B-A3B-4bit-MTP',
      model_path: 'rapid-mlx/Qwen4-35B-A3B-4bit-MTP',
      aliases: ['qwen4-35b'],
      state: 'resident'
    },
    {
      id: 'qwen4-35b-a3b-4bit',
      model_path: 'mlx-community/Qwen4-35B-A3B-4bit-text',
      aliases: [],
      state: 'resident'
    }
  ]
}
const [source] = normalizeAgentModelRouteSources([
  {
    id: 'rapid-mlx',
    label: 'Rapid-MLX',
    baseUrl: 'http://127.0.0.1:7659',
    agents: ['claude', 'hermes', 'pi'],
    command: '/opt/local-agent {agent} --route-model={model}'
  }
])

function labels(models: ReturnType<typeof liveModelsFromAnswers>, agent: 'claude' | 'pi') {
  return routesFromLiveModels([{ source: source!, models }])[agent]?.map((r) => [r.model, r.label])
}

describe('agent model route live sync', () => {
  it('lists each model once, by alias, marked by whether it runs MTP', () => {
    const expected = [
      ['qwen4-35b', 'Qwen4 35B (MTP) · Rapid-MLX'],
      ['qwen4-35b-a3b-4bit', 'Qwen4 35B (no MTP) · Rapid-MLX']
    ]
    expect(labels(liveModelsFromAnswers(residency, listed), 'claude')).toEqual(expected)
    // Without the residency endpoint, the path-named twin of an alias is still dropped.
    expect(labels(liveModelsFromAnswers(null, listed), 'claude')).toEqual(expected)
    expect(labels(liveModelsFromAnswers(residency, listed), 'pi')?.map(([id]) => id)).toEqual([
      'rapid-mlx/qwen4-35b',
      'rapid-mlx/qwen4-35b-a3b-4bit'
    ])
    expect(() => liveModelsFromAnswers(residency, null)).toThrow()
  })

  it('takes a per-source label override by id or path', () => {
    const [withLabels] = normalizeAgentModelRouteSources([
      { ...source, labels: { 'mlx-community/Qwen4-35B-A3B-4bit-text': 'Qwen4 plain' } }
    ])
    const routes = routesFromLiveModels([
      { source: withLabels!, models: liveModelsFromAnswers(residency, listed) }
    ])
    expect(routes.hermes?.map((route) => route.label)).toEqual([
      'Qwen4 35B (MTP) · Rapid-MLX',
      'Qwen4 plain · Rapid-MLX'
    ])
  })

  it("hides the agent's own entry for a model's path-named twin, keeping the routed command", () => {
    const agentModelRoutes = routesFromLiveModels([
      { source: source!, models: liveModelsFromAnswers(residency, listed) }
    ])
    expect(agentModelRoutes.hermes?.[0]?.command).toBe(
      '/opt/local-agent hermes --route-model=qwen4-35b'
    )
    const own = (id: string) => ({ id, label: id, isDefault: false, efforts: [] })
    const catalog = withAgentModelRouteModels(
      { agentModelRoutes },
      'hermes',
      {
        origin: 'probe',
        fetchedAt: 0,
        listingNamesConfiguredModel: false,
        models: [
          own('custom:rapid-mlx-qwen4:rapid-mlx/Qwen4-35B-A3B-4bit-MTP'),
          own('custom:rapid-mlx-qwen4:qwen4-35b')
        ]
      },
      new Set(['qwen4-35b', 'qwen4-35b-a3b-4bit'])
    )
    expect(catalog.origin === 'unknown' ? [] : catalog.models.map((m) => m.id)).toEqual([
      'custom:rapid-mlx-qwen4:qwen4-35b',
      'qwen4-35b',
      'qwen4-35b-a3b-4bit'
    ])
  })
})
