import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSetWaitReasonResult } from '#shared/agent-conversations/agent-conversation-contracts'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { RuntimeClientError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'
import {
  AGENT_WAIT_REASON_HANDLERS,
  runAgentWaitReason,
  type WaitReasonRpcClient
} from './agent-wait-reason'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

function parseWaitReasonCli(argv: string[]) {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

function fakeClient(
  options: {
    isRemote?: boolean
    result?: AgentSetWaitReasonResult
    error?: unknown
  } = {}
) {
  const calls: { method: string; params: unknown }[] = []
  const call: WaitReasonRpcClient['call'] = async (
    method,
    params
  ): Promise<RuntimeRpcSuccess<AgentSetWaitReasonResult>> => {
    calls.push({ method, params })
    if (options.error) {
      throw options.error
    }
    return {
      id: 'rpc-1',
      ok: true,
      _meta: { runtimeId: 'rt-1' },
      result: options.result ?? {
        targetKind: 'terminal',
        paneKey: 'tab-1:leaf-1',
        terminalHandle: 'term_1',
        waitReason: 'Waiting on CI',
        cleared: false
      }
    }
  }
  const client: WaitReasonRpcClient = {
    call,
    isRemote: options.isRemote ?? false
  }
  return { calls, client }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('orca agent wait-reason CLI', () => {
  it('registers the handler and parses positional reason, --reason flag, and --clear cleanly', () => {
    expect(typeof AGENT_WAIT_REASON_HANDLERS['agent wait-reason']).toBe('function')

    const positional = parseWaitReasonCli(['agent', 'wait-reason', 'Waiting on CI', '--json'])
    expect(positional.commandPath).toEqual(['agent', 'wait-reason'])
    expect(positional.flags.get('reason')).toBe('Waiting on CI')
    expect(positional.flags.get('json')).toBe(true)

    const flagged = parseWaitReasonCli(['agent', 'wait-reason', '--reason', 'Waiting on review'])
    expect(flagged.flags.get('reason')).toBe('Waiting on review')

    const cleared = parseWaitReasonCli(['agent', 'wait-reason', '--clear'])
    expect(cleared.flags.get('clear')).toBe(true)
  })

  it('targets ordinary terminal sessions outside orchestration via ORCA_TERMINAL_HANDLE and ORCA_PANE_KEY', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { calls, client } = fakeClient()

    await runAgentWaitReason({
      flags: new Map<string, string | boolean>([['reason', '  Waiting   on CI  ']]),
      client,
      json: false,
      env: {
        ORCA_TERMINAL_HANDLE: 'term_abc',
        ORCA_PANE_KEY: 'tab-1:leaf-1'
      }
    })

    expect(calls).toEqual([
      {
        method: 'agent.setWaitReason',
        params: {
          reason: 'Waiting on CI',
          terminalHandle: 'term_abc',
          paneKey: 'tab-1:leaf-1'
        }
      }
    ])
  })

  it('targets native/structured chat sessions outside orchestration via ORCA_AGENT_SESSION_ID', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { calls, client } = fakeClient({
      result: {
        targetKind: 'chat',
        sessionId: 'chat-session-42',
        waitReason: 'Waiting on review',
        cleared: false
      }
    })

    await runAgentWaitReason({
      flags: new Map<string, string | boolean>([['reason', 'Waiting on review']]),
      client,
      json: true,
      env: {
        ORCA_AGENT_SESSION_ID: 'chat-session-42'
      }
    })

    expect(calls).toEqual([
      {
        method: 'agent.setWaitReason',
        params: {
          reason: 'Waiting on review',
          sessionId: 'chat-session-42'
        }
      }
    ])
  })

  it('clears wait reason explicitly with --clear', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { calls, client } = fakeClient({
      result: {
        targetKind: 'chat',
        sessionId: 'chat-session-42',
        waitReason: null,
        cleared: true
      }
    })

    await runAgentWaitReason({
      flags: new Map<string, string | boolean>([['clear', true]]),
      client,
      json: false,
      env: {
        ORCA_AGENT_SESSION_ID: 'chat-session-42'
      }
    })

    expect(calls).toEqual([
      {
        method: 'agent.setWaitReason',
        params: {
          reason: null,
          sessionId: 'chat-session-42'
        }
      }
    ])
  })

  it('rejects empty reasons, conflicting flags, newlines, control chars, over-length, missing caller, and remote host', async () => {
    const { calls, client } = fakeClient()
    const chatEnv = { ORCA_AGENT_SESSION_ID: 'chat-session-42' }

    await expect(
      runAgentWaitReason({ flags: new Map(), client, json: false, env: chatEnv })
    ).rejects.toThrow(/--clear/)

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([
          ['reason', 'Waiting on CI'],
          ['clear', true]
        ]),
        client,
        json: false,
        env: chatEnv
      })
    ).rejects.toThrow(/--clear/)

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', '   ']]),
        client,
        json: false,
        env: chatEnv
      })
    ).rejects.toThrow(/empty/i)

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', 'Line 1\nLine 2']]),
        client,
        json: false,
        env: chatEnv
      })
    ).rejects.toThrow(/single line/i)

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', 'Bad\u001b[31mtext']]),
        client,
        json: false,
        env: chatEnv
      })
    ).rejects.toThrow(/control/i)

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', 'a'.repeat(81)]]),
        client,
        json: false,
        env: chatEnv
      })
    ).rejects.toThrow(/80/)

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', 'Waiting on CI']]),
        client,
        json: false,
        env: {}
      })
    ).rejects.toThrow(/session|terminal/i)

    const remote = fakeClient({ isRemote: true })
    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', 'Waiting on CI']]),
        client: remote.client,
        json: false,
        env: chatEnv
      })
    ).rejects.toThrow(/local|host|environment/i)

    expect(calls).toHaveLength(0)
  })

  it('surfaces a clean incompatible_runtime error on older hosts lacking agent.setWaitReason', async () => {
    const olderHost = fakeClient({
      error: new RuntimeClientError('method_not_found', 'Unknown method agent.setWaitReason')
    })

    await expect(
      runAgentWaitReason({
        flags: new Map<string, string | boolean>([['reason', 'Waiting on CI']]),
        client: olderHost.client,
        json: false,
        env: { ORCA_TERMINAL_HANDLE: 'term_abc' }
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
  })
})
