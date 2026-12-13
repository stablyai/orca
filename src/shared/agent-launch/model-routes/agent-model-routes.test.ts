import { describe, expect, it } from 'vitest'
import {
  crossesAgentModelRoute,
  launchModelFromArgs,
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
    { source, models: ['qwen4-35b-a3b-4bit', 'bad; rm -rf ~', '$(id)'] }
  ])
  const settings = { agentModelRoutes, agentCmdOverrides: { claude: '/usr/bin/claude-custom' } }

  it('routes only plain model ids, under every agent of the source', () => {
    expect(agentModelRoutes).toEqual({
      pi: [
        {
          model: 'qwen4-35b-a3b-4bit',
          label: 'qwen4-35b-a3b-4bit · Rapid-MLX',
          command: '/opt/local-agent pi qwen4-35b-a3b-4bit'
        }
      ],
      claude: [
        {
          model: 'qwen4-35b-a3b-4bit',
          label: 'qwen4-35b-a3b-4bit · Rapid-MLX',
          command: '/opt/local-agent claude qwen4-35b-a3b-4bit'
        }
      ]
    })
    expect(
      normalizeAgentModelRoutes({ pi: [{ model: 'x`id`', label: 'x', command: '/bin/x' }] })
    ).toEqual({})
  })

  it('swaps the command only for a routed model and leaves other launches untouched', () => {
    expect(
      withAgentModelRouteCommand(settings, 'claude', 'qwen4-35b-a3b-4bit').agentCmdOverrides
    ).toEqual({ claude: '/opt/local-agent claude qwen4-35b-a3b-4bit' })
    expect(withAgentModelRouteCommand(settings, 'claude', 'opus')).toBe(settings)
    expect(withAgentModelRouteCommand(settings, 'hermes', 'qwen4-35b-a3b-4bit')).toBe(settings)
    expect(launchModelFromArgs('--verbose --model qwen4-35b-a3b-4bit')).toBe('qwen4-35b-a3b-4bit')
  })

  it('refuses a chat moving between endpoints', () => {
    expect(crossesAgentModelRoute(settings, 'pi', 'qwen4-35b-a3b-4bit', 'gpt-5')).toBe(true)
    expect(crossesAgentModelRoute(settings, 'pi', 'gpt-5', 'qwen4-35b-a3b-4bit')).toBe(true)
    expect(crossesAgentModelRoute(settings, 'pi', 'gpt-5', 'gpt-5.1')).toBe(false)
    expect(crossesAgentModelRoute(settings, 'pi', undefined, 'qwen4-35b-a3b-4bit')).toBe(false)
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
      'qwen4-35b-a3b-4bit'
    ])
  })
})
