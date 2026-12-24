import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { DESKTOP_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { BitbucketConnectParams } from '../../../../../../shared/rpc-contract/source-control/bitbucket-params'
import { BITBUCKET_METHODS } from './bitbucket'

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  status: vi.fn(),
  resetPreflight: vi.fn()
}))
vi.mock('../../../../../bitbucket/credential-connection', () => ({
  connectBitbucket: mocks.connect,
  disconnectBitbucket: mocks.disconnect,
  getBitbucketConnectionStatus: mocks.status
}))
vi.mock('../../../../../preflight/agent-detection', () => ({
  _resetPreflightCache: mocks.resetPreflight
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only read the caller.
const context = { caller: DESKTOP_RPC_CALLER } as RpcContext

function method(name: string) {
  return BITBUCKET_METHODS.find((entry) => entry.name === name)!
}

function callMethod(name: string, params: unknown): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params match the method's schema.
  const handler = method(name).handler as (input: unknown, ctx: RpcContext) => Promise<unknown>
  return handler(params, context)
}

describe('bitbucket credential RPCs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('saves the credential on this host and refreshes its preflight', async () => {
    mocks.connect.mockResolvedValue({ ok: true, account: 'dev' })
    const params = BitbucketConnectParams.parse({
      authMode: 'basic',
      email: 'dev@example.com',
      apiToken: 'secret',
      baseUrl: null
    })

    await expect(callMethod('bitbucket.connect', params)).resolves.toEqual({
      ok: true,
      account: 'dev'
    })
    expect(mocks.connect).toHaveBeenCalledWith(params)
    expect(mocks.resetPreflight).toHaveBeenCalledTimes(1)
  })

  it('keeps the preflight cache when Bitbucket rejects the credential', async () => {
    mocks.connect.mockResolvedValue({ ok: false, error: 'rejected', errorCode: 'rejected' })

    await callMethod('bitbucket.connect', { authMode: 'token', accessToken: 'x' })
    expect(mocks.resetPreflight).not.toHaveBeenCalled()
  })

  it('refuses a paired agent while allowing Bitbucket credential changes by a person', async () => {
    mocks.connect.mockResolvedValue({ ok: true, account: 'dev' })
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime ID; the handlers use the credential store.
      runtime: { getRuntimeId: () => 'runtime-test' } as OrcaRuntimeService,
      methods: BITBUCKET_METHODS
    })
    const paired = {
      callerScope: { kind: 'runtime-paired', grants: [] },
      pairedDeviceId: 'd1'
    } as const
    const calls = [
      ['bitbucket.connect', { authMode: 'token', accessToken: 'test-token' }],
      ['bitbucket.disconnect', null]
    ] as const
    const dispatch = (method: string, params: unknown, options?: RpcDispatchStreamingOptions) =>
      dispatcher.dispatch({ id: '1', authToken: 'test', method, params }, options)

    for (const [name, params] of calls) {
      await expect(
        dispatch(name, params, {
          ...paired,
          clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
        })
      ).resolves.toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('Settings > Integrations')
        }
      })
    }
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.disconnect).not.toHaveBeenCalled()

    for (const [name, params] of calls) {
      await expect(dispatch(name, params, paired)).resolves.toMatchObject({ ok: true })
      await expect(dispatch(name, params, { caller: DESKTOP_RPC_CALLER })).resolves.toMatchObject({
        ok: true
      })
      await expect(dispatch(name, params)).resolves.toMatchObject({ ok: true })
    }
  })

  it('rejects an unknown auth mode before touching the store', () => {
    expect(BitbucketConnectParams.safeParse({ authMode: 'oauth' }).success).toBe(false)
  })

  it('refuses a plain-http base URL that would send the secret in the clear', () => {
    const parse = (baseUrl: string | null) =>
      BitbucketConnectParams.safeParse({ authMode: 'token', accessToken: 'x', baseUrl }).success

    expect(parse('http://bitbucket.example.com/rest/api')).toBe(false)
    expect(parse('ftp://bitbucket.example.com')).toBe(false)
    expect(parse('not a url')).toBe(false)
    expect(parse('https://bitbucket.example.com/rest/api')).toBe(true)
    expect(parse('http://localhost:7990/rest/api')).toBe(true)
    expect(parse('')).toBe(true)
    expect(parse(null)).toBe(true)
  })
})
