import { describe, expect, it } from 'vitest'
import {
  crossesAgentModelRoute,
  launchModelFromArgs,
  normalizeAgentModelRouteSources,
  normalizeAgentModelRoutes,
  routesFromLiveModels,
  withAgentModelRouteCommand,
  withAgentModelRouteModels
} from './agent-model-routes'

const source = {
  id: 'rapid-mlx',
  label: 'Rapid-MLX',
  baseUrl: 'http://127.0.0.1:7659',
  agents: ['pi' as const, 'claude' as const],
  command: '/opt/local-agent {agent} {model}'
}

describe('agent model routes', () => {
  const agentModelRoutes = routesFromLiveModels([
    { source, models: [{ id: 'qwen4-35b-a3b-4bit' }, { id: 'bad; rm -rf ~' }, { id: '$(id)' }] }
  ])
  const settings = { agentModelRoutes, agentCmdOverrides: { claude: '/usr/bin/claude-custom' } }

  it('routes only plain model ids, under every agent of the source', () => {
    expect(agentModelRoutes).toEqual({
      pi: [
        {
          model: 'rapid-mlx/qwen4-35b-a3b-4bit',
          label: 'Qwen4 35B A3B · Rapid-MLX',
          command: '/opt/local-agent pi qwen4-35b-a3b-4bit',
          served: 'qwen4-35b-a3b-4bit',
          source: 'rapid-mlx'
        }
      ],
      claude: [
        {
          model: 'qwen4-35b-a3b-4bit',
          label: 'Qwen4 35B A3B · Rapid-MLX',
          command: '/opt/local-agent claude qwen4-35b-a3b-4bit',
          source: 'rapid-mlx'
        }
      ]
    })
    expect(
      normalizeAgentModelRoutes({ pi: [{ model: 'x`id`', label: 'x', command: '/bin/x' }] })
    ).toEqual({})
  })

  it('carries a source env with valid names onto its saved routes', () => {
    const [withEnv] = normalizeAgentModelRouteSources([
      { ...source, env: { HERMES_HOME: '/h/profiles/rapid', 'BAD NAME': 'x', N: 1 } }
    ])
    const saved = normalizeAgentModelRoutes(
      routesFromLiveModels([{ source: withEnv!, models: [{ id: 'm' }] }])
    )
    expect(saved.claude?.[0]?.env).toEqual({ HERMES_HOME: '/h/profiles/rapid' })
  })

  it('swaps the command only for a routed model and leaves other launches untouched', () => {
    expect(
      withAgentModelRouteCommand(settings, 'claude', 'qwen4-35b-a3b-4bit').agentCmdOverrides
    ).toEqual({ claude: '/opt/local-agent claude qwen4-35b-a3b-4bit' })
    expect(withAgentModelRouteCommand(settings, 'claude', 'opus')).toBe(settings)
    expect(withAgentModelRouteCommand(settings, 'hermes', 'qwen4-35b-a3b-4bit')).toBe(settings)
    expect(launchModelFromArgs('claude', '--verbose --model qwen4-35b-a3b-4bit', 'posix')).toBe(
      'qwen4-35b-a3b-4bit'
    )
  })

  it("refuses a chat moving between endpoints, not among one source's models", () => {
    expect(launchModelFromArgs('codex', '-m routed', 'posix')).toBe('routed')
    expect(
      launchModelFromArgs('claude', '--append-system-prompt "Use -m routed"', 'posix')
    ).toBeUndefined()
    expect(crossesAgentModelRoute(settings, 'claude', 'qwen4-35b-a3b-4bit', 'opus')).toBe(true)
    expect(crossesAgentModelRoute(settings, 'claude', 'opus', 'qwen4-35b-a3b-4bit')).toBe(true)
    expect(crossesAgentModelRoute(settings, 'claude', 'opus', 'sonnet')).toBe(false)
    expect(crossesAgentModelRoute(settings, 'claude', undefined, 'qwen4-35b-a3b-4bit')).toBe(false)
    expect(
      crossesAgentModelRoute(settings, 'claude', undefined, 'qwen4-35b-a3b-4bit', null)
    ).toBe(true)
    const twoModels = routesFromLiveModels([
      { source, models: [{ id: 'qwen4-35b-a3b-4bit' }, { id: 'qwen4-35b-uncensored' }] }
    ])
    const saved = { agentModelRoutes: normalizeAgentModelRoutes(twoModels) }
    expect(
      crossesAgentModelRoute(saved, 'claude', 'qwen4-35b-a3b-4bit', 'qwen4-35b-uncensored')
    ).toBe(false)
  })

  it('lists only models the server serves now', () => {
    const catalog = { origin: 'unknown' as const }
    expect(withAgentModelRouteModels(settings, 'pi', catalog, new Set())).toBe(catalog)
    const listed = withAgentModelRouteModels(
      settings,
      'pi',
      catalog,
      new Set(['qwen4-35b-a3b-4bit'])
    )
    expect(listed.origin === 'unknown' ? [] : listed.models.map((model) => model.id)).toEqual([
      'rapid-mlx/qwen4-35b-a3b-4bit'
    ])
  })

  it('qualifies omp/opencode ids, honors models allowlist, and exposes configured efforts', () => {
    const [splash] = normalizeAgentModelRouteSources([
      {
        id: 'omlx-splash',
        label: 'oMLX Splash',
        baseUrl: 'http://127.0.0.1:8000',
        agents: ['hermes', 'omp', 'opencode', 'codex'],
        command: '/opt/omlx-agent {agent} --route-model={model}',
        models: ['mlx-community--Qwen4-35B-A3B-4bit'],
        labels: { 'mlx-community--Qwen4-35B-A3B-4bit': 'Qwen4 35B A3B' },
        efforts: ['low', 'medium', 'high']
      }
    ])
    const routes = routesFromLiveModels([
      {
        source: splash!,
        models: [
          { id: 'incoai--Qwen4-35B-A3B-DFlash2' },
          { id: 'mlx-community--Qwen4-35B-A3B-4bit' }
        ]
      }
    ])
    expect(routes.hermes?.map((r) => r.model)).toEqual(['mlx-community--Qwen4-35B-A3B-4bit'])
    expect(routes.codex?.map((r) => r.model)).toEqual(['mlx-community--Qwen4-35B-A3B-4bit'])
    expect(routes.omp?.map((r) => r.model)).toEqual([
      'omlx-splash/mlx-community--Qwen4-35B-A3B-4bit'
    ])
    expect(routes.opencode?.map((r) => r.model)).toEqual([
      'omlx-splash/mlx-community--Qwen4-35B-A3B-4bit'
    ])
    const listed = withAgentModelRouteModels(
      { agentModelRoutes: normalizeAgentModelRoutes(routes) },
      'hermes',
      { origin: 'unknown' as const },
      new Set(['mlx-community--Qwen4-35B-A3B-4bit'])
    )
    expect(listed.origin === 'unknown' ? [] : listed.models).toEqual([
      {
        id: 'mlx-community--Qwen4-35B-A3B-4bit',
        label: 'Qwen4 35B A3B · oMLX Splash',
        isDefault: false,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ]
      }
    ])
  })

  it('preserves unknown while listing is in progress or on passive reads, and merges full OpenCode/Pi catalogs', () => {
    const [splash] = normalizeAgentModelRouteSources([
      {
        id: 'omlx-splash',
        label: 'oMLX Splash',
        baseUrl: 'http://127.0.0.1:8000',
        agents: ['opencode', 'pi'],
        command: '/opt/omlx-agent {agent} --route-model={model}',
        models: ['NemoChonk-Nano-95B']
      }
    ])
    const routeSettings = {
      agentModelRoutes: normalizeAgentModelRoutes(
        routesFromLiveModels([{ source: splash!, models: [{ id: 'NemoChonk-Nano-95B' }] }])
      )
    }
    const live = new Set(['NemoChonk-Nano-95B'])

    const pending = { origin: 'unknown' as const, listingInProgress: true as const }
    expect(withAgentModelRouteModels(routeSettings, 'opencode', pending, live)).toBe(pending)
    expect(withAgentModelRouteModels(routeSettings, 'pi', pending, live)).toBe(pending)

    const passive = { origin: 'unknown' as const }
    expect(
      withAgentModelRouteModels(routeSettings, 'opencode', passive, live, { preserveUnknown: true })
    ).toBe(passive)
    expect(
      withAgentModelRouteModels(routeSettings, 'pi', passive, live, { preserveUnknown: true })
    ).toBe(passive)

    const openCodeFull = withAgentModelRouteModels(
      routeSettings,
      'opencode',
      {
        origin: 'probe',
        fetchedAt: 1,
        models: [
          {
            id: 'opencode/big-pickle',
            label: 'opencode/Big Pickle',
            isDefault: false,
            efforts: []
          },
          { id: 'zai-coding-plan/glm-5.3', label: 'GLM 5.3', isDefault: false, efforts: [] }
        ]
      },
      live
    )
    expect(openCodeFull.origin === 'unknown' ? [] : openCodeFull.models.map((m) => m.id)).toEqual([
      'opencode/big-pickle',
      'zai-coding-plan/glm-5.3',
      'omlx-splash/NemoChonk-Nano-95B'
    ])

    const piFull = withAgentModelRouteModels(
      routeSettings,
      'pi',
      {
        origin: 'probe',
        fetchedAt: 1,
        models: [
          {
            id: 'anthropic/claude-opus-5-5',
            label: 'Claude Opus 5.5',
            isDefault: false,
            efforts: []
          },
          { id: 'kimi-coding/k3', label: 'K3', isDefault: false, efforts: [] }
        ]
      },
      live
    )
    expect(piFull.origin === 'unknown' ? [] : piFull.models.map((m) => m.id)).toEqual([
      'anthropic/claude-opus-5-5',
      'kimi-coding/k3',
      'omlx-splash/NemoChonk-Nano-95B'
    ])
  })
})
