import { describe, expect, it, vi } from 'vitest'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { HERMES_LAUNCH_SPEC } from '../../../hermes/hermes-acp-launch-spec'
import {
  normalizeAgentModelRouteSources,
  normalizeAgentModelRoutes,
  routesFromLiveModels
} from '../../../../shared/agent-launch/model-routes/agent-model-routes'
import { optionRefreshHost } from '../host/testing/structured-agent-session-option-refresh.test-fixture'
import { hostTestRestingOptionsRecord } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { pickAgentSessionOption } from '../../../runtime/agent-session/records/agent-session-record-options'

const sources = normalizeAgentModelRouteSources([
  {
    id: 'omlx-splash',
    label: 'oMLX Splash',
    baseUrl: 'http://127.0.0.1:8000',
    agents: ['hermes'],
    command: '/opt/omlx-agent {agent} --route-model={model}',
    efforts: ['low', 'medium', 'high']
  },
  {
    id: 'omniroute',
    label: 'OmniRoute',
    baseUrl: 'http://127.0.0.1:8080',
    agents: ['hermes'],
    command: '/opt/omni-agent {agent} --route-model={model}'
  }
])

const [omlxSource, omniSource] = sources

const routeSettings = {
  agentModelRoutes: normalizeAgentModelRoutes(
    routesFromLiveModels([
      {
        source: omlxSource!,
        models: [
          { id: 'NemoChonk-Nano-95B', shadows: ['mlx-community/NemoChonk-Nano-95B'] },
          { id: 'Qwen3.8-30B' }
        ]
      },
      {
        source: omniSource!,
        models: [{ id: 'omni-pro' }]
      }
    ])
  )
}

const liveRoutedIds = new Set(['NemoChonk-Nano-95B', 'Qwen3.8-30B', 'omni-pro'])

vi.mock('../../../agent-launch/model-routes/agent-model-route-store', () => ({
  agentModelRouteSettings: () => routeSettings,
  sessionLaunchedRouteEndpoint: () => undefined,
  agentModelRouteLiveSync: () => ({
    liveModels: async () => liveRoutedIds,
    lastLiveModels: () => liveRoutedIds
  })
}))

import { recordStructuredAgentSessionOptionIntent } from './structured-agent-session-option-intent'

const hermesDefinition = acpStructuredAgentDefinition(HERMES_LAUNCH_SPEC)

describe('live ACP Hermes routed models', () => {
  it('merges live routed models into live Hermes options without duplicates while preserving current selection', async () => {
    const host = optionRefreshHost({
      provider: 'hermes',
      options: { model: 'NemoChonk-Nano-95B' },
      definition: hermesDefinition
    })
    host.live = {
      models: [
        {
          id: 'anthropic/claude-sonnet-4-6',
          label: 'Claude Sonnet 4.6',
          isDefault: true,
          efforts: []
        },
        { id: 'NemoChonk-Nano-95B', label: 'NemoChonk-Nano-95B', isDefault: false, efforts: [] },
        {
          id: 'custom:omlx:mlx-community/NemoChonk-Nano-95B',
          label: 'Shadowed NemoChonk',
          isDefault: false,
          efforts: []
        }
      ],
      listedModelIds: [
        'anthropic/claude-sonnet-4-6',
        'NemoChonk-Nano-95B',
        'custom:omlx:mlx-community/NemoChonk-Nano-95B'
      ],
      current: { model: 'NemoChonk-Nano-95B', confirmed: ['model'] }
    }

    const result = await host.read()

    expect(result.models.map((row) => row.id)).toEqual([
      'anthropic/claude-sonnet-4-6',
      'NemoChonk-Nano-95B',
      'Qwen3.8-30B',
      'omni-pro'
    ])
    expect(
      result.models.find((row) => row.id === 'Qwen3.8-30B')?.efforts.map((e) => e.value)
    ).toEqual(['low', 'medium', 'high'])
    expect(result.listedModelIds).toEqual([
      'anthropic/claude-sonnet-4-6',
      'NemoChonk-Nano-95B',
      'Qwen3.8-30B',
      'omni-pro'
    ])
    expect(result.current).toMatchObject({
      model: 'NemoChonk-Nano-95B',
      acceptedInputSources: { model: 'saved' },
      confirmed: ['model']
    })
  })

  it('keeps crossesAgentModelRoute safety intact for live Hermes model picks', async () => {
    let record: ReturnType<typeof hostTestRestingOptionsRecord> = {
      ...hostTestRestingOptionsRecord('session-1'),
      provider: 'hermes',
      options: { model: 'NemoChonk-Nano-95B' }
    }
    const deps: Parameters<typeof recordStructuredAgentSessionOptionIntent>[0] = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: These cases only issue pick-option, whose store result is the updated record.
      store: {
        getRecord: () => record,
        replaceSessionOptions: async () => record,
        updateRecord: async (
          _sessionId: string,
          command: Parameters<
            Parameters<typeof recordStructuredAgentSessionOptionIntent>[0]['store']['updateRecord']
          >[1]
        ) => {
          if (command.kind === 'pick-option') {
            const picked = pickAgentSessionOption(record, command.args)
            record = { ...record, options: { ...picked.options } }
          }
          return record
        }
      } as Parameters<typeof recordStructuredAgentSessionOptionIntent>[0]['store'],
      agents: {
        definition: () => hermesDefinition
      }
    }
    const ctx = {
      sessionId: 'session-1',
      fence: record.lease.runtimeFence,
      publish: () => {},
      now: () => 100
    }

    // Same route source (omlx-splash): allowed.
    const sameSource = await recordStructuredAgentSessionOptionIntent(deps, ctx, {
      key: 'model',
      value: 'Qwen3.8-30B'
    })
    expect(sameSource.ok).toBe(true)
    expect(record.options?.model).toBe('Qwen3.8-30B')

    // Different route source (omniroute): refused.
    const otherSource = await recordStructuredAgentSessionOptionIntent(deps, ctx, {
      key: 'model',
      value: 'omni-pro'
    })
    expect(otherSource.ok).toBe(false)
    if (!otherSource.ok) {
      expect(otherSource.refusal.message).toContain('another server')
    }

    // Unrouted live model from a routed session: refused.
    const unrouted = await recordStructuredAgentSessionOptionIntent(deps, ctx, {
      key: 'model',
      value: 'anthropic/claude-sonnet-4-6'
    })
    expect(unrouted.ok).toBe(false)
    if (!unrouted.ok) {
      expect(unrouted.refusal.message).toContain('another server')
    }
  })
})
