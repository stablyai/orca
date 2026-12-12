// `--environment relayed-wsl:<serverId>:<hostId>` reaches a paired machine's WSL host through that
// machine, and never runs a call on the machine itself in the host's place.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { RuntimeClient } from '../client'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_STAGED_CODE
} from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'

type Sent = { method: string; params: unknown; executionHost: unknown }

const { machine, sent, dialed, recorded, nextReply } = vi.hoisted(() => {
  const capabilities: string[] = []
  const sentCalls: Sent[] = []
  const dialedSelectors: (string | null)[] = []
  const usage: [string, unknown][] = []
  const reply: { value: null | ((method: string, params: unknown) => unknown) } = { value: null }
  return {
    machine: { capabilities },
    sent: sentCalls,
    dialed: dialedSelectors,
    recorded: usage,
    nextReply: reply
  }
})

// The socket layer: the machine answers status first on the socket, and a status the caller
// refuses ends the socket before the call it vets goes out, as the real request socket does.
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    _connection: unknown,
    method: string,
    params: unknown,
    _timeoutMs: number,
    envelope?: { executionHost?: unknown },
    validateStatus?: (status: unknown) => void
  ) => {
    validateStatus?.({
      id: 's',
      ok: true,
      result: {
        runtimeProtocolVersion: 1,
        minCompatibleRuntimeClientVersion: 0,
        capabilities: machine.capabilities
      },
      _meta: { runtimeId: 'windows-runtime' }
    })
    sent.push({ method, params, executionHost: envelope?.executionHost })
    const reply = nextReply.value?.(method, params)
    return (
      reply ?? { id: 'r', ok: true, result: { ran: method }, _meta: { runtimeId: 'wsl-runtime' } }
    )
  }
}))
vi.mock('../pairing/runtime-remote-pairing', () => ({
  resolveRemoteConnection: async (_path: string, _code: string | null, selector: string | null) => {
    dialed.push(selector)
    return { endpoint: `ws://${selector}`, credential: 'c', hostPublicKeyB64: 'k' }
  }
}))
vi.mock('../pairing/recipe-vm-wake-gate', () => ({
  prepareRecipeVmEnvironmentCall: async () => 'ready'
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: (_path: string, selector: string, usage: unknown) =>
    recorded.push([selector, usage])
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [{ id: 'windows', name: 'Windows' }]
}))
vi.mock('../../../shared/remote-runtime/protocol/protocol-compat', () => ({
  evaluateRuntimeCompat: () => ({ kind: 'compatible' }),
  describeRuntimeCompatBlock: () => ''
}))

const SELECTOR = 'relayed-wsl:windows:wsl%3AUbuntu'
const client = () => new RuntimeClient('/data', 5_000, null, SELECTOR)

beforeEach(() => {
  machine.capabilities = [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
  sent.length = 0
  dialed.length = 0
  recorded.length = 0
  nextReply.value = null
})

describe('a call under a relayed WSL host selector', () => {
  it('fails closed on a machine that does not relay, so nothing runs on that machine', async () => {
    machine.capabilities = []
    const runtime = client()
    for (const method of ['status.get', 'repo.list']) {
      await expect(runtime.call(method)).rejects.toMatchObject({
        code: 'remote_runtime_unavailable',
        message: expect.stringMatching(/Windows needs an Orca update/)
      })
    }
    expect(sent).toEqual([])
  })

  it('dials the machine and names the WSL host on every call, its status read included', async () => {
    const runtime = client()
    await runtime.call('status.get')
    await runtime.call('repo.list')
    await runtime.call('worktree.ps')
    expect(dialed.every((selector) => selector === 'windows')).toBe(true)
    expect(sent).toEqual(
      ['status.get', 'repo.list', 'worktree.ps'].map((method) => ({
        method,
        params: undefined,
        executionHost: 'runtime:wsl%3AUbuntu'
      }))
    )
    // Usage is recorded on the machine, under its own runtime, never the WSL host's.
    expect(recorded.length).toBeGreaterThan(0)
    expect(
      recorded.every(
        ([id, usage]) => id === 'windows' && JSON.stringify(usage).includes('windows-runtime')
      )
    ).toBe(true)
  })

  it('reads a staged reply’s parts from the WSL host that staged it', async () => {
    const whole = { id: 'r', ok: true, result: { big: true }, _meta: { runtimeId: 'wsl-runtime' } }
    const text = JSON.stringify(whole)
    nextReply.value = (method) =>
      method === RUNTIME_RPC_READ_STAGED_REPLY_METHOD
        ? { id: 'p', ok: true, result: { text }, _meta: { runtimeId: 'wsl-runtime' } }
        : {
            id: 'r',
            ok: false,
            error: {
              code: RUNTIME_RPC_REPLY_STAGED_CODE,
              message: 'staged',
              data: { replyId: 'reply-1', length: text.length }
            },
            _meta: { runtimeId: 'wsl-runtime' }
          }
    const response = await client().call('worktree.ps')
    expect(response.result).toEqual({ big: true })
    expect(sent.map((call) => [call.method, call.executionHost])).toEqual([
      ['worktree.ps', 'runtime:wsl%3AUbuntu'],
      [RUNTIME_RPC_READ_STAGED_REPLY_METHOD, 'runtime:wsl%3AUbuntu']
    ])
  })

  it('names the machine and how to start a stopped host when the machine can’t reach it', async () => {
    nextReply.value = () => ({
      id: 'r',
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message: 'The WSL host Ubuntu is stopped. Start it on your computer.'
      },
      _meta: { runtimeId: 'windows-runtime' }
    })
    const failure = await client()
      .call('repo.list')
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({
      code: 'remote_runtime_unavailable',
      message: expect.stringMatching(
        /^Windows can’t reach this WSL host.*start it in Orca on Windows/
      )
    })
    expect(failure instanceof Error ? failure.message : '').not.toContain('your computer')
  })
})
