import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import {
  AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  resolveLocalReplyTimeoutMs,
  resolveRuntimeMethodTimeoutMs
} from '../runtime/connection/runtime-request-timeout'
import { AGENT_LAUNCH_HANDLERS } from './agent-launch'
import { callAgentLaunch, readCliAgentLaunch, readCliCustomCliLaunch } from './agent-launch-request'

afterEach(() => {
  vi.restoreAllMocks()
})

const OLDER_HOST = ['agent.launch.v2', 'agent.launch.local-presentation.v1']

it('sends an Antigravity effort outside the built-in list only to a host that checks it', async () => {
  const call = vi.fn(async () => ({
    result: {
      outcome: { kind: 'terminal', handle: 'term-1' },
      worktreeId: 'wt-1',
      receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: '' }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callAgentLaunch uses only client.call.
  const client = { call } as unknown as RuntimeClient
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
      { target: { kind: 'existing', worktree: 'id:wt-1' } },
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

it('gives customCliAgent.launch a 60s reply timeout above the host 45s budget on local and remote replies', () => {
  expect(resolveLocalReplyTimeoutMs('customCliAgent.launch', 30_000, undefined)).toBe(60_000)
  expect(resolveRuntimeMethodTimeoutMs('customCliAgent.launch', {}, 30_000)).toBe(60_000)
})

it('refuses custom CLI agent launches on older hosts and refuses --surface chat before RPCs', async () => {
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
        ['agent', 'Team Wrapper'],
        ['worktree', 'id:wt-1'],
        ['surface', 'chat']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toThrow('Custom CLI agents launch in a terminal')
  expect(call).not.toHaveBeenCalled()
})

it('parses --ephemeral and --parent-session and gates them on agent.launch.ephemeral.v1', async () => {
  const parentId = '44444444-4444-4444-8444-444444444444'
  const parsed = readCliAgentLaunch(
    new Map<string, string | boolean>([
      ['ephemeral', true],
      ['parent-session', `orca_session_id:${parentId}`]
    ]),
    'claude',
    { createsWorktree: false }
  )
  expect(parsed).toMatchObject({
    agent: 'claude',
    ephemeral: true,
    parentSessionId: parentId
  })

  expect(() =>
    readCliAgentLaunch(new Map([['parent-session', 'bad']]), 'claude', { createsWorktree: false })
  ).toThrow('--parent-session')

  expect(() =>
    readCliCustomCliLaunch(new Map<string, string | boolean>([['ephemeral', true]]))
  ).toThrow('--ephemeral')
  expect(() =>
    readCliCustomCliLaunch(new Map<string, string | boolean>([['parent-session', parentId]]))
  ).toThrow('--parent-session')

  const client = new RuntimeClient('/tmp/orca-agent-launch-ephemeral-test', 5000)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    ok: true as const,
    id: 'req-1',
    result: {
      outcome: { kind: 'structured', sessionId: 'child-1234', handle: 'agent-session-child-1234' },
      worktreeId: 'wt-1',
      receipt: { mode: 'structured', preferred: 'structured', reason: 'user_default', detail: '' }
    },
    _meta: { runtimeId: 'test-runtime' }
  }))

  await expect(
    callAgentLaunch(
      client,
      parsed,
      { target: { kind: 'existing', worktree: 'id:wt-1' } },
      OLDER_HOST
    )
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  expect(call).not.toHaveBeenCalled()

  await callAgentLaunch(client, parsed, { target: { kind: 'existing', worktree: 'id:wt-1' } }, [
    ...OLDER_HOST,
    'agent.launch.ephemeral.v1'
  ])
  expect(call).toHaveBeenCalledWith(
    'agent.launch',
    expect.objectContaining({
      agent: 'claude',
      ephemeral: true,
      parentSessionId: parentId
    }),
    undefined
  )
})
