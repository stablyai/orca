import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as OptionCatalogModule from '../../shared/agent-session/options/agent-session-option-catalog'
import type * as ChatSupportModule from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentSessionOptionCatalog } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type * as AgentLaunchRequestModule from './agent-launch-request'

const CAPABLE_AGENTS = new Set(['alpha-agent', 'beta-agent', 'disabled-agent'])

vi.mock(
  '../../shared/agent-session/options/agent-session-option-catalog',
  async (importOriginal) => {
    const actual = await importOriginal<typeof OptionCatalogModule>()
    return {
      ...actual,
      getAgentSessionOptionLaunchCatalog: (
        agent: string
      ): Partial<AgentSessionOptionCatalog> | null =>
        CAPABLE_AGENTS.has(agent) ? { supportsWorkerLaunchPreferences: true } : null
    }
  }
)

vi.mock(
  '../../shared/agent-launch/permissions/agent-chat-permission-support',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ChatSupportModule>()
    return {
      ...actual,
      isNativeChatAgent: (agent: string) => CAPABLE_AGENTS.has(agent)
    }
  }
)

vi.mock('./agent-launch-request', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentLaunchRequestModule>()
  return {
    ...actual,
    parseCliAgent: (value: string) => value
  }
})

import { AGENT_MODEL_HANDLERS } from './agent-models'

const RUNTIME_ID = 'rt_test'
const LISTING_AGENT_IDS = ['alpha-agent', 'beta-agent', 'disabled-agent', 'unsupported-agent']

function createClient(
  catalogs: Record<string, unknown>,
  installedAgents: string[] = LISTING_AGENT_IDS,
  disabledTuiAgents: string[] = ['disabled-agent']
) {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method === 'preflight.installedAgents') {
      return {
        id: 'req_installed',
        ok: true,
        result: {
          agents: installedAgents,
          settings: { disabledTuiAgents }
        },
        _meta: { runtimeId: RUNTIME_ID }
      }
    }
    if (method === 'agentSession.modelCatalog') {
      const agent =
        params && typeof params === 'object' && 'agent' in params ? String(params.agent) : ''
      const entry = catalogs[agent]
      if (entry instanceof Error) {
        throw entry
      }
      return {
        id: `req_catalog_${agent}`,
        ok: true,
        result: entry,
        _meta: { runtimeId: RUNTIME_ID }
      }
    }
    throw new Error(`Unexpected RPC call: ${method}`)
  })
  return { client, call }
}

beforeEach(() => {
  vi.stubEnv('ORCA_WORKTREE_ID', '')
  vi.stubEnv('ORCA_WORKSPACE_ID', '')
  vi.stubEnv('ORCA_CLI_CWD', '')
  vi.stubEnv('ORCA_ORCHESTRATION_COMPATIBILITY', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('orca agent models without --agent', () => {
  it('lists models across every enabled installed agent that supports discovery, grouped by agent', async () => {
    const { client, call } = createClient({
      'alpha-agent': {
        origin: 'probe',
        fetchedAt: 100,
        models: [
          { id: 'alpha-1', label: 'Alpha One', isDefault: true, efforts: [] },
          { id: 'alpha-2', label: 'Alpha Two', isDefault: false, efforts: [] }
        ]
      },
      'beta-agent': {
        origin: 'live-session',
        fetchedAt: 200,
        models: [{ id: 'beta-1', label: 'Beta One', isDefault: true, efforts: [] }]
      }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map(),
      client,
      cwd: '/',
      json: false
    })

    expect(call).toHaveBeenCalledTimes(3)
    expect(log).toHaveBeenCalledWith(
      [
        'alpha-agent',
        '  alpha-1\tAlpha One (default)',
        '  alpha-2\tAlpha Two',
        '',
        'beta-agent',
        '  beta-1\tBeta One (default)'
      ].join('\n')
    )
  })

  it('prints an array of { agent, models } entries in --json mode', async () => {
    const { client } = createClient({
      'alpha-agent': {
        origin: 'probe',
        fetchedAt: 100,
        models: [{ id: 'alpha-1', label: 'Alpha One', isDefault: true, efforts: [] }]
      },
      'beta-agent': {
        origin: 'live-session',
        fetchedAt: 200,
        models: [{ id: 'beta-1', label: 'Beta One', isDefault: false, efforts: [] }]
      }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map(),
      client,
      cwd: '/',
      json: true
    })

    const payload = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(payload.ok).toBe(true)
    expect(payload.result).toEqual([
      {
        agent: 'alpha-agent',
        origin: 'probe',
        fetchedAt: 100,
        models: [{ id: 'alpha-1', label: 'Alpha One', isDefault: true, efforts: [] }]
      },
      {
        agent: 'beta-agent',
        origin: 'live-session',
        fetchedAt: 200,
        models: [{ id: 'beta-1', label: 'Beta One', isDefault: false, efforts: [] }]
      }
    ])
  })

  it('keeps showing other agents and notes the failing one when one agent fails to list', async () => {
    const { client } = createClient({
      'alpha-agent': {
        origin: 'unknown',
        unavailable: { reason: 'notSignedIn' }
      },
      'beta-agent': {
        origin: 'probe',
        fetchedAt: 200,
        models: [{ id: 'beta-1', label: 'Beta One', isDefault: true, efforts: [] }]
      }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map(),
      client,
      cwd: '/',
      json: false
    })

    expect(log).toHaveBeenCalledWith(
      [
        'alpha-agent',
        '  (unavailable: The provider account is signed out.)',
        '',
        'beta-agent',
        '  beta-1\tBeta One (default)'
      ].join('\n')
    )

    log.mockClear()
    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map(),
      client,
      cwd: '/',
      json: true
    })

    const payload = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(payload.result).toEqual([
      {
        agent: 'alpha-agent',
        models: [],
        error: 'The provider account is signed out.'
      },
      {
        agent: 'beta-agent',
        origin: 'probe',
        fetchedAt: 200,
        models: [{ id: 'beta-1', label: 'Beta One', isDefault: true, efforts: [] }]
      }
    ])
  })

  it.each([
    ['method_not_found', 'incompatible_runtime'],
    ['runtime_unavailable', 'runtime_unavailable']
  ] as const)(
    'surfaces host-level %s error as %s instead of swallowing it as a per-agent note',
    async (thrownCode, expectedCode) => {
      const { client } = createClient({
        'alpha-agent': new RuntimeClientError(thrownCode, 'host error'),
        'beta-agent': new RuntimeClientError(thrownCode, 'host error')
      })

      await expect(
        AGENT_MODEL_HANDLERS['agent models']!({
          flags: new Map(),
          client,
          cwd: '/',
          json: false
        })
      ).rejects.toMatchObject({ code: expectedCode })
    }
  )

  it('keeps single-agent output unchanged when --agent is provided', async () => {
    const { client, call } = createClient({
      'alpha-agent': {
        origin: 'probe',
        fetchedAt: 100,
        models: [{ id: 'alpha-1', label: 'Alpha One', isDefault: true, efforts: [] }]
      }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map([['agent', 'alpha-agent']]),
      client,
      cwd: '/',
      json: false
    })

    expect(call).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith('alpha-1\tAlpha One (default)')
  })
})

describe('orca agent models --refresh', () => {
  const OBSERVATION_CAPABILITY = 'agent-session.model-catalog.observation.v1'
  const COHERENT_CAPABILITY = 'agent-session.coherent-model-catalog.v1'

  // A host that echoes requestId and reports refreshed only when `proof` says so.
  function createRefreshClient(options: {
    proof: 'refreshed' | 'stale' | 'wrong-request' | 'none' | 'truthy'
    capabilities?: string[]
  }) {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const seen: Record<string, unknown>[] = []
    const call = vi
      .spyOn(client, 'call')
      .mockImplementation(async (method, params, opts?: unknown) => {
        if (method === 'preflight.installedAgents') {
          return {
            id: 'req_installed',
            ok: true,
            result: { agents: ['alpha-agent'], settings: { disabledTuiAgents: [] } },
            _meta: { runtimeId: RUNTIME_ID }
          }
        }
        if (method !== 'agentSession.modelCatalog') {
          throw new Error(`Unexpected RPC call: ${method}`)
        }
        const request = params as Record<string, unknown>
        const requestSelection = (
          opts as { requestSelection?: { paramsForStatus: (raw: unknown) => unknown } }
        )?.requestSelection
        requestSelection?.paramsForStatus({
          runtimeId: RUNTIME_ID,
          capabilities: options.capabilities ?? [COHERENT_CAPABILITY, OBSERVATION_CAPABILITY]
        })
        seen.push(request)
        const requestId = request.requestId as string | undefined
        const observation = {
          scope: 'scope-1',
          observationSeq: 3,
          confirmedAt: 500,
          ...(options.proof === 'wrong-request'
            ? { requestId: 'someone-else' }
            : requestId !== undefined
              ? { requestId }
              : {}),
          ...(options.proof === 'refreshed' || options.proof === 'wrong-request'
            ? { refreshed: true as const }
            : options.proof === 'truthy'
              ? { refreshed: 'false' }
              : {})
        }
        return {
          id: 'req_catalog',
          ok: true,
          result: {
            origin: 'probe',
            fetchedAt: 500,
            models: [{ id: 'alpha-1', label: 'Alpha One', isDefault: true, efforts: [] }],
            ...(options.proof === 'none' ? {} : { observation })
          },
          _meta: { runtimeId: RUNTIME_ID }
        }
      })
    return { client, call, seen }
  }

  it('refuses --refresh without --agent before any RPC call', async () => {
    const { client, call } = createClient({})
    await expect(
      AGENT_MODEL_HANDLERS['agent models']!({
        flags: new Map([['refresh', 'true']]),
        client,
        cwd: '/',
        json: false
      })
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses --request-id without --agent before any RPC call', async () => {
    const { client, call } = createClient({})
    await expect(
      AGENT_MODEL_HANDLERS['agent models']!({
        flags: new Map([['request-id', 'router-req-42']]),
        client,
        cwd: '/',
        json: false
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call).not.toHaveBeenCalled()
  })

  it('sends relist and a fresh requestId, and succeeds only when the host proves the refresh', async () => {
    const { client, seen } = createRefreshClient({ proof: 'refreshed' })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map([
        ['agent', 'alpha-agent'],
        ['refresh', 'true']
      ]),
      client,
      cwd: '/',
      json: true
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ agent: 'alpha-agent', relist: true })
    expect(typeof seen[0]?.requestId).toBe('string')
    expect(log).toHaveBeenCalled()
  })

  it('sends the caller-named --request-id and prints the proof that echoes it', async () => {
    const { client, seen } = createRefreshClient({ proof: 'refreshed' })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await AGENT_MODEL_HANDLERS['agent models']!({
      flags: new Map([
        ['agent', 'alpha-agent'],
        ['refresh', 'true'],
        ['request-id', 'router-req-42']
      ]),
      client,
      cwd: '/',
      json: true
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      agent: 'alpha-agent',
      relist: true,
      requestId: 'router-req-42'
    })
    const printed = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
    expect(printed.result.observation).toMatchObject({
      requestId: 'router-req-42',
      refreshed: true
    })
  })

  it.each([
    ['without --refresh', [['request-id', 'router-req-42']]],
    [
      'empty',
      [
        ['refresh', 'true'],
        ['request-id', '']
      ]
    ],
    [
      'longer than 128 characters',
      [
        ['refresh', 'true'],
        ['request-id', 'x'.repeat(129)]
      ]
    ]
  ] as const)('refuses --request-id %s before any RPC call', async (_label, extra) => {
    const { client, seen } = createRefreshClient({ proof: 'refreshed' })
    await expect(
      AGENT_MODEL_HANDLERS['agent models']!({
        flags: new Map<string, string | boolean>([['agent', 'alpha-agent'], ...extra]),
        client,
        cwd: '/',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(seen).toHaveLength(0)
  })

  it.each([
    ['no observation', 'none'],
    ['observation without refreshed', 'stale'],
    ['refreshed with a different requestId', 'wrong-request'],
    ['a truthy refreshed that is not the literal true', 'truthy']
  ] as const)('fails with model_catalog_refresh_unproven for %s', async (_label, proof) => {
    const { client } = createRefreshClient({ proof })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await expect(
      AGENT_MODEL_HANDLERS['agent models']!({
        flags: new Map([
          ['agent', 'alpha-agent'],
          ['refresh', 'true']
        ]),
        client,
        cwd: '/',
        json: false
      })
    ).rejects.toMatchObject({ code: 'model_catalog_refresh_unproven' })
  })

  it('refuses a host that lacks the observation capability instead of sending relist', async () => {
    const { client, seen } = createRefreshClient({
      proof: 'refreshed',
      capabilities: [COHERENT_CAPABILITY]
    })
    await expect(
      AGENT_MODEL_HANDLERS['agent models']!({
        flags: new Map([
          ['agent', 'alpha-agent'],
          ['refresh', 'true']
        ]),
        client,
        cwd: '/',
        json: false
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(seen).toHaveLength(0)
  })
})
