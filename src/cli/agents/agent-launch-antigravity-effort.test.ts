import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  closeAdmittedEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '#shared/remote-runtime/host-store/runtime-environment-store-execution'
import { RuntimeClient } from '../runtime/client'
import { addEnvironmentFromPairingCode } from '../runtime/pairing/environments'
import {
  AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  resolveLocalReplyTimeoutMs,
  resolveRuntimeMethodTimeoutMs
} from '../runtime/connection/runtime-request-timeout'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { AGENT_LAUNCH_HANDLERS } from './agent-launch'
import { callAgentLaunch, readCliAgentLaunch, readCliCustomCliLaunch } from './agent-launch-request'

afterEach(() => {
  vi.restoreAllMocks()
})

const OLDER_HOST = ['agent.launch.v2', 'agent.launch.local-presentation.v1']

it('preserves --effort none for Codex without raising model effort limits', () => {
  const launch = (model: string, effort: string) =>
    readCliAgentLaunch(
      new Map([
        ['surface', 'chat'],
        ['model', model],
        ['effort', effort]
      ]),
      'codex',
      { createsWorktree: false }
    ).sessionOptions

  expect(launch('codex-provider:local/my-model', 'none')).toEqual({
    model: 'codex-provider:local/my-model',
    effort: 'none'
  })
  expect(launch('gpt-5.5', 'none')).toEqual({ model: 'gpt-5.5', effort: 'none' })
  expect(() => launch('gpt-5.5', 'max')).toThrow('does not support effort max')
})

it('refuses launch efforts an older host can silently drop', async () => {
  const call = vi.fn(async () => ({
    result: {
      outcome: { kind: 'terminal', handle: 'term-1' },
      worktreeId: 'wt-1',
      receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: '' }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callAgentLaunch uses only client.call.
  const client = { call } as unknown as RuntimeClient
  const request = { target: { kind: 'existing', worktree: 'id:wt-1' } } as const
  await expect(
    callAgentLaunch(
      client,
      { agent: 'codex', sessionOptions: { model: 'gpt-6-astra', effort: 'none' } },
      request,
      OLDER_HOST
    )
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })

  const launch = (effort: string, capabilities: string[]) =>
    callAgentLaunch(
      client,
      readCliAgentLaunch(
        new Map([
          ['model', 'gemini-4-neon'],
          ['effort', effort]
        ]),
        'antigravity',
        { createsWorktree: false }
      ),
      request,
      capabilities
    )

  await expect(launch('xhigh', OLDER_HOST)).rejects.toThrow('does not support effort xhigh')
  expect(call).not.toHaveBeenCalled()

  await launch('high', OLDER_HOST)
  await launch('xhigh', [...OLDER_HOST, 'agent.launch.antigravity-listed-effort.v1'])
  expect(call).toHaveBeenCalledTimes(2)
})

it('validates custom CLI agent launch flags without requiring --surface', () => {
  expect(readCliCustomCliLaunch(new Map([['prompt', 'fix bug']]))).toEqual({ prompt: 'fix bug' })
  expect(
    readCliCustomCliLaunch(
      new Map([
        ['surface', 'terminal'],
        ['prompt', 'go']
      ])
    )
  ).toEqual({ prompt: 'go' })
  expect(() => readCliCustomCliLaunch(new Map([['surface', 'chat']]))).toThrow(
    'Custom CLI agents launch in a terminal'
  )
  expect(() => readCliCustomCliLaunch(new Map([['model', 'x']]))).toThrow('--model or --effort')
  expect(() => readCliCustomCliLaunch(new Map([['effort', 'high']]))).toThrow('--model or --effort')
  expect(() => readCliCustomCliLaunch(new Map([['retry-launch', '2026-01-01T00:00:00Z']]))).toThrow(
    '--retry-launch is not supported'
  )
})

it('launches custom CLI agents by name through customCliAgent.launch and surfaces warnings', async () => {
  const call = vi.fn(async (method: string) => {
    if (method === 'status.get') {
      return {
        result: {
          capabilities: [
            AGENT_LAUNCH_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY
          ]
        }
      }
    }
    if (method === 'customCliAgent.launch') {
      return {
        result: {
          terminal: {
            handle: 'term-9',
            tabId: 'tab-9',
            worktreeId: 'wt-1',
            warning: 'cwd fallback'
          },
          customAgentId: 'team-wrapper',
          customAgentName: 'Team Wrapper',
          promptDelivered: true,
          warning: 'prompt delayed'
        }
      }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses client.call and client.isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_LAUNCH_HANDLERS['agent launch']!({
    flags: new Map([
      ['agent', 'Team Wrapper'],
      ['worktree', 'id:wt-1'],
      ['prompt', 'fix bug']
    ]),
    client,
    cwd: '/tmp',
    json: true
  })

  expect(call).toHaveBeenCalledWith('customCliAgent.launch', {
    agent: 'Team Wrapper',
    worktree: 'id:wt-1',
    prompt: 'fix bug',
    presentation: 'background'
  })
  expect(call.mock.calls.some(([method]) => method === 'agent.launch')).toBe(false)
  expect(log).toHaveBeenCalledTimes(1)
  const printed: unknown = JSON.parse(String(log.mock.calls[0]?.[0]))
  expect(printed).toMatchObject({
    result: {
      customAgentId: 'team-wrapper',
      name: 'Team Wrapper',
      handle: 'term-9',
      tabId: 'tab-9',
      worktreeId: 'wt-1',
      surface: 'terminal',
      promptDelivered: true,
      warning: 'cwd fallback\nprompt delayed'
    }
  })
})

it('gives customCliAgent.launch and customAcpAgent.launch a 60s reply timeout on local and remote replies', () => {
  expect(resolveLocalReplyTimeoutMs('customCliAgent.launch', 30_000, undefined)).toBe(60_000)
  expect(resolveRuntimeMethodTimeoutMs('customCliAgent.launch', {}, 30_000)).toBe(60_000)
  expect(resolveLocalReplyTimeoutMs('customAcpAgent.launch', 30_000, undefined)).toBe(60_000)
  expect(resolveRuntimeMethodTimeoutMs('customAcpAgent.launch', {}, 30_000)).toBe(60_000)
})

it('launches registered custom ACP agents via customAcpAgent.launch with or without --surface chat', async () => {
  const call = vi.fn(async (method: string) => {
    if (method === 'status.get') {
      return {
        result: {
          capabilities: [
            AGENT_LAUNCH_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY
          ]
        }
      }
    }
    if (method === 'customAgent.list') {
      return {
        result: {
          customAcpAgents: [{ id: 'dirac-luna-acp', name: 'Dirac Luna' }],
          customCliAgents: [],
          remote: false
        }
      }
    }
    if (method === 'customAcpAgent.launch') {
      return {
        result: {
          sessionId: 'sess-acp-1',
          handle: 'agent-session:sess-acp-1',
          tabId: 'agent-session:sess-acp-1',
          worktreeId: 'wt-1',
          customAgentId: 'dirac-luna-acp',
          customAgentName: 'Dirac Luna',
          promptDelivered: true
        }
      }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses client.call and client.isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_LAUNCH_HANDLERS['agent launch']!({
    flags: new Map([
      ['agent', 'dirac-luna-acp'],
      ['worktree', 'id:wt-1'],
      ['surface', 'chat'],
      ['model', 'luna-pro'],
      ['effort', 'high'],
      ['prompt', 'Reply READY']
    ]),
    client,
    cwd: '/tmp',
    json: true
  })

  expect(call).toHaveBeenCalledWith('customAcpAgent.launch', {
    agent: 'dirac-luna-acp',
    worktree: 'id:wt-1',
    model: 'luna-pro',
    effort: 'high',
    prompt: 'Reply READY',
    presentation: 'background'
  })
  expect(call.mock.calls.some(([method]) => method === 'customAgent.list')).toBe(false)
  const printed: unknown = JSON.parse(String(log.mock.calls[0]?.[0]))
  expect(printed).toMatchObject({
    result: {
      customAgentId: 'dirac-luna-acp',
      name: 'Dirac Luna',
      sessionId: 'sess-acp-1',
      handle: 'agent-session:sess-acp-1',
      tabId: 'agent-session:sess-acp-1',
      worktreeId: 'wt-1',
      surface: 'chat',
      promptDelivered: true
    }
  })

  call.mockClear()
  log.mockClear()
  await AGENT_LAUNCH_HANDLERS['agent launch']!({
    flags: new Map([
      ['agent', 'Dirac Luna'],
      ['worktree', 'id:wt-1']
    ]),
    client,
    cwd: '/tmp',
    json: true
  })
  expect(call).toHaveBeenCalledWith('customAgent.list', { worktree: 'id:wt-1' })
  expect(call).toHaveBeenCalledWith('customAcpAgent.launch', {
    agent: 'Dirac Luna',
    worktree: 'id:wt-1',
    presentation: 'background'
  })
})

it('refuses custom CLI and custom ACP agent launches on older hosts', async () => {
  const call = vi.fn(async (method: string) => {
    if (method !== 'status.get') {
      throw new Error(`Unexpected RPC ${method}`)
    }
    return { result: { capabilities: [AGENT_LAUNCH_RUNTIME_CAPABILITY] } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses client.call and client.isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient

  await expect(
    AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map([
        ['agent', 'Team Wrapper'],
        ['worktree', 'id:wt-1']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toThrow('This Orca host cannot launch custom CLI agents from the CLI')
  expect(call.mock.calls.some(([method]) => method === 'customCliAgent.launch')).toBe(false)

  call.mockClear()
  await expect(
    AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map([
        ['agent', 'dirac-luna-acp'],
        ['worktree', 'id:wt-1'],
        ['surface', 'chat']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toThrow('This Orca host cannot launch custom ACP agents from the CLI')
  expect(call.mock.calls.some(([method]) => method === 'customAcpAgent.launch')).toBe(false)
})

it('resolves remote custom agents via customAgent.list and falls back to settings.get on older hosts', async () => {
  const call = vi.fn(async (method: string) => {
    if (method === 'status.get') {
      return {
        result: {
          capabilities: [
            AGENT_LAUNCH_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY
          ]
        }
      }
    }
    if (method === 'customAgent.list') {
      return {
        result: {
          customAcpAgents: [{ id: 'remote-acp', name: 'Remote ACP' }],
          customCliAgents: [],
          remote: true
        }
      }
    }
    if (method === 'customAcpAgent.launch') {
      return {
        result: {
          sessionId: 'sess-remote-1',
          handle: 'agent-session:sess-remote-1',
          tabId: 'agent-session:sess-remote-1',
          worktreeId: 'repo-1::/remote/app',
          customAgentId: 'remote-acp',
          customAgentName: 'Remote ACP',
          promptDelivered: true
        }
      }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses client.call and client.isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await expect(
    AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map([
        ['agent', 'remote-acp'],
        ['retry-launch', '2026-01-01T00:00:00Z']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toThrow('--retry-launch is not supported for custom agents')
  expect(call).not.toHaveBeenCalled()

  await AGENT_LAUNCH_HANDLERS['agent launch']!({
    flags: new Map([
      ['agent', 'remote-acp'],
      ['worktree', 'id:repo-1::/remote/app'],
      ['prompt', 'Reply READY']
    ]),
    client,
    cwd: '/tmp',
    json: true
  })

  expect(call).toHaveBeenCalledWith('customAgent.list', { worktree: 'id:repo-1::/remote/app' })
  expect(call).toHaveBeenCalledWith('customAcpAgent.launch', {
    agent: 'remote-acp',
    worktree: 'id:repo-1::/remote/app',
    prompt: 'Reply READY',
    presentation: 'background'
  })
  const printed: unknown = JSON.parse(String(log.mock.calls[0]?.[0]))
  expect(printed).toMatchObject({
    result: {
      customAgentId: 'remote-acp',
      name: 'Remote ACP',
      sessionId: 'sess-remote-1',
      worktreeId: 'repo-1::/remote/app',
      surface: 'chat',
      promptDelivered: true
    }
  })

  const olderCall = vi.fn(async (method: string) => {
    if (method === 'status.get') {
      return {
        result: {
          capabilities: [
            AGENT_LAUNCH_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
            AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY
          ]
        }
      }
    }
    if (method === 'customAgent.list') {
      throw new RuntimeRpcFailureError({
        id: '1',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method' }
      })
    }
    if (method === 'settings.get') {
      return {
        result: {
          settings: {
            customAcpAgents: [],
            customCliAgents: [{ id: 'local-cli', name: 'Local CLI', command: 'local-cli' }]
          }
        }
      }
    }
    if (method === 'customCliAgent.launch') {
      return {
        result: {
          terminal: { handle: 'term-1', tabId: 'tab-1', worktreeId: 'wt-1' },
          customAgentId: 'local-cli',
          customAgentName: 'Local CLI'
        }
      }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses client.call and client.isRemote.
  const olderClient = { call: olderCall, isRemote: false } as unknown as RuntimeClient
  await AGENT_LAUNCH_HANDLERS['agent launch']!({
    flags: new Map([
      ['agent', 'local-cli'],
      ['worktree', 'id:wt-1']
    ]),
    client: olderClient,
    cwd: '/tmp',
    json: true
  })
  expect(olderCall).toHaveBeenCalledWith('settings.get')
  expect(olderCall).toHaveBeenCalledWith('customCliAgent.launch', {
    agent: 'local-cli',
    worktree: 'id:wt-1',
    presentation: 'background'
  })
})

it('focuses direct remote custom ACP and CLI launches on the local desktop and warns when no local window reveals them', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-custom-focus-'))
  try {
    useInlineEnvironmentStoreForCli()
    const saved = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'other-mac',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'token',
        publicKeyB64: Buffer.alloc(32, 1).toString('base64')
      })
    })
    let desktopNavigated = true
    const revealCalls: unknown[] = []
    vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
      this: RuntimeClient,
      method,
      params
    ) {
      if (!this.isRemote && method === 'terminal.reveal') {
        revealCalls.push(params)
        return {
          id: 'reveal',
          ok: true,
          result: { reveal: { navigated: desktopNavigated } },
          _meta: { runtimeId: 'host' }
        }
      }
      throw new Error(`Unexpected prototype RPC ${method}`)
    })

    const remoteCall = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return {
          result: {
            capabilities: [
              AGENT_LAUNCH_RUNTIME_CAPABILITY,
              AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
              AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY
            ]
          }
        }
      }
      if (method === 'customAcpAgent.launch') {
        return {
          result: {
            sessionId: 'sess-remote-focus',
            handle: 'agent-session:sess-remote-focus',
            tabId: 'agent-session:sess-remote-focus',
            worktreeId: 'repo-1::/srv/app',
            customAgentId: 'remote-acp',
            customAgentName: 'Remote ACP'
          }
        }
      }
      if (method === 'customCliAgent.launch') {
        return {
          result: {
            terminal: {
              handle: 'term-remote-focus',
              tabId: 'tab-remote-focus',
              paneKey: makePaneKey('tab-remote-focus', '33333333-3333-4333-8333-333333333333'),
              worktreeId: 'repo-1::/srv/app'
            },
            customAgentId: 'remote-cli',
            customAgentName: 'Remote CLI'
          }
        }
      }
      throw new Error(`Unexpected remote RPC ${method}`)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses call, isRemote, environmentSelector, and userDataPath.
    const remoteClient = {
      call: remoteCall,
      isRemote: true,
      environmentSelector: 'other-mac',
      userDataPath
    } as unknown as RuntimeClient
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map<string, string | boolean>([
        ['agent', 'remote-acp'],
        ['surface', 'chat'],
        ['worktree', 'id:repo-1::/srv/app'],
        ['environment', 'other-mac'],
        ['focus', true]
      ]),
      client: remoteClient,
      cwd: '/tmp',
      json: true
    })
    expect(remoteCall).toHaveBeenLastCalledWith('customAcpAgent.launch', {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/srv/app',
      presentation: 'background'
    })
    expect(revealCalls).toEqual([
      {
        worktreeId: 'repo-1::/srv/app',
        tabId: 'agent-session:sess-remote-focus',
        executionHostId: `runtime:${saved.id}`
      }
    ])
    expect(JSON.parse(String(log.mock.lastCall?.[0]))).not.toMatchObject({
      result: { warning: expect.any(String) }
    })

    desktopNavigated = false
    await AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map<string, string | boolean>([
        ['agent', 'remote-acp'],
        ['surface', 'chat'],
        ['worktree', 'id:repo-1::/srv/app'],
        ['environment', 'other-mac'],
        ['focus', true]
      ]),
      client: remoteClient,
      cwd: '/tmp',
      json: false
    })
    expect(String(log.mock.lastCall?.[0])).toContain('warning:')
    expect(String(log.mock.lastCall?.[0])).toContain('sess-remote-focus')

    desktopNavigated = true
    revealCalls.length = 0
    await AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map<string, string | boolean>([
        ['agent', 'remote-cli'],
        ['surface', 'terminal'],
        ['worktree', 'id:repo-1::/srv/app'],
        ['environment', 'other-mac'],
        ['focus', true]
      ]),
      client: remoteClient,
      cwd: '/tmp',
      json: true
    })
    expect(revealCalls).toEqual([
      {
        worktreeId: 'repo-1::/srv/app',
        tabId: 'tab-remote-focus',
        leafId: '33333333-3333-4333-8333-333333333333',
        executionHostId: `runtime:${saved.id}`
      }
    ])
    expect(JSON.parse(String(log.mock.lastCall?.[0]))).not.toMatchObject({
      result: { warning: expect.any(String) }
    })

    desktopNavigated = false
    await AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map<string, string | boolean>([
        ['agent', 'remote-cli'],
        ['surface', 'terminal'],
        ['worktree', 'id:repo-1::/srv/app'],
        ['environment', 'other-mac'],
        ['focus', true]
      ]),
      client: remoteClient,
      cwd: '/tmp',
      json: false
    })
    expect(String(log.mock.lastCall?.[0])).toContain('warning:')
    expect(String(log.mock.lastCall?.[0])).toContain(
      '--environment other-mac --terminal term-remote-focus'
    )

    desktopNavigated = true
    revealCalls.length = 0
    const relayedEnvironmentId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: saved.id,
      hostEnvironmentId: 'wsl:Ubuntu'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler uses call, isRemote, environmentSelector, and userDataPath.
    const relayedClient = {
      call: remoteCall,
      isRemote: true,
      environmentSelector: relayedEnvironmentId,
      userDataPath
    } as unknown as RuntimeClient
    await AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map<string, string | boolean>([
        ['agent', 'remote-cli'],
        ['surface', 'terminal'],
        ['worktree', 'id:repo-1::/srv/app'],
        ['environment', relayedEnvironmentId],
        ['focus', true]
      ]),
      client: relayedClient,
      cwd: '/tmp',
      json: true
    })
    expect(remoteCall).toHaveBeenLastCalledWith('customCliAgent.launch', {
      agent: 'remote-cli',
      worktree: 'id:repo-1::/srv/app',
      presentation: 'background'
    })
    expect(revealCalls).toEqual([
      {
        worktreeId: 'repo-1::/srv/app',
        tabId: 'tab-remote-focus',
        leafId: '33333333-3333-4333-8333-333333333333',
        executionHostId: toRuntimeExecutionHostId(relayedEnvironmentId)
      }
    ])
    expect(JSON.parse(String(log.mock.lastCall?.[0]))).not.toMatchObject({
      result: { warning: expect.any(String) }
    })
  } finally {
    await closeAdmittedEnvironmentStore()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
