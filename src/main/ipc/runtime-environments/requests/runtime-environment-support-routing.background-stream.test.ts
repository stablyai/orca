// A background session-tabs stream (a hidden window's woken mirror) is idle-passive on the shared
// control socket and never stamps the host's "last used"; a user's stream still does (#70636).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'

const mocks = vi.hoisted(() => ({
  recordUsage: vi.fn(),
  subscribeShared: vi.fn(),
  support: 'supported'
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: mocks.recordUsage
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://wsl' })
}))
vi.mock('../connections/runtime-environment-shared-control-support', () => ({
  supportsSharedControl: async () => ({ kind: mocks.support, runtimeId: 'rt-1', evidence: {} })
}))
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: async () => ({
    requestId: 'req-1',
    close: () => {},
    sendBinary: () => false
  })
}))
vi.mock('../connections/runtime-environment-capability-evidence', () => ({
  isRuntimeEnvironmentCapabilityOutcomeCurrent: () => true
}))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  subscribeRemoteRuntimeSharedControlRequest: mocks.subscribeShared,
  getRemoteRuntimeSharedControlDiagnostics: () => null
}))

const { subscribeSupportRoutedRuntimeEnvironment } =
  await import('./runtime-environment-support-routing')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked routing reads only the id.
const environment = { id: 'env-wsl' } as KnownRuntimeEnvironment

async function openStream(background: boolean | undefined, onOwnSocket?: () => void) {
  let onResponse: ((response: unknown) => void) | undefined
  mocks.subscribeShared.mockImplementation(
    async (_id, _connection, _method, _params, _timeout, callbacks) => {
      onResponse = callbacks.onResponse
      return { requestId: 'req-1', close: () => {}, sendBinary: () => false }
    }
  )
  await subscribeSupportRoutedRuntimeEnvironment({
    userDataPath: '/tmp/user-data',
    environment,
    method: 'session.tabs.subscribeAll',
    params: {},
    timeoutMs: 15_000,
    callbacks: { onEvent: () => {}, onClose: () => {}, onOwnSocket },
    isCurrent: () => true,
    ...(background === undefined ? {} : { background })
  })
  onResponse?.({ id: 'req-1', ok: true, result: { type: 'ready' }, _meta: { runtimeId: 'rt-1' } })
  return mocks.subscribeShared.mock.calls.at(-1)
}

describe('support-routed background streams', () => {
  beforeEach(() => {
    mocks.recordUsage.mockReset()
    mocks.subscribeShared.mockReset()
    mocks.support = 'supported'
  })

  it('opens a background stream idle-passive and stamps no usage', async () => {
    const call = await openStream(true)
    expect(call?.[7]).toEqual({ idlePassive: true })
    expect(mocks.recordUsage).not.toHaveBeenCalled()
  })

  it("keeps a user's stream untagged and stamps its usage", async () => {
    const call = await openStream(undefined)
    expect(call?.[7]).toBeUndefined()
    expect(mocks.recordUsage).toHaveBeenCalledWith('/tmp/user-data', 'env-wsl', {
      runtimeId: 'rt-1'
    })
  })

  it('tells when an old server needs a socket of its own for a stream', async () => {
    const onOwnSocket = vi.fn()
    await openStream(undefined, onOwnSocket)
    expect(onOwnSocket).not.toHaveBeenCalled()
    mocks.support = 'unsupported'
    await openStream(undefined, onOwnSocket)
    expect(onOwnSocket).toHaveBeenCalledOnce()
  })
})
