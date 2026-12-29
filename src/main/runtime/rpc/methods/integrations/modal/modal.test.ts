import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { DESKTOP_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { MODAL_METHODS } from './modal'
import { noClientBrowserPages } from '../../../testing/no-client-browser-pages.test-fixtures'

const mocks = vi.hoisted(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
vi.mock('../../../../../modal/modal-connection', () => ({
  connectModal: mocks.connect,
  disconnectModal: mocks.disconnect,
  getModalConnectionStatus: vi.fn(),
  listConnectedModalContainers: vi.fn()
}))

describe('modal credential RPCs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('refuses a paired agent while allowing Modal token changes by a person', async () => {
    mocks.connect.mockResolvedValue({ ok: true, account: { workspace: 'acme-ml' } })
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime ID; the handlers use the token store.
      runtime: {
        parts: { host: { getRuntimeId: () => 'runtime-test' }, browser: noClientBrowserPages }
      } as unknown as OrcaRuntimeService,
      methods: MODAL_METHODS
    })
    const paired = {
      callerScope: { kind: 'runtime-paired', grants: [] },
      pairedDeviceId: 'd1'
    } as const
    const calls = [
      ['modal.connect', { tokenId: 'ak-TESTID', tokenSecret: 'as-TESTSECRET' }],
      ['modal.disconnect', null]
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
        error: { code: 'invalid_argument', message: expect.stringContaining('modal connect') }
      })
    }
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.disconnect).not.toHaveBeenCalled()

    for (const [name, params] of calls) {
      await expect(dispatch(name, params, { caller: DESKTOP_RPC_CALLER })).resolves.toMatchObject({
        ok: true
      })
      await expect(dispatch(name, params)).resolves.toMatchObject({ ok: true })
    }
    // A secret with a line break would corrupt the modal child's environment.
    await expect(
      dispatch('modal.connect', { tokenId: 'ak-TESTID', tokenSecret: 'as-A\nMODAL_PROFILE=x' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(mocks.connect).toHaveBeenCalledTimes(2)
  })
})
