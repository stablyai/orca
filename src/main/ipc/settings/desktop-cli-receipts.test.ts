import { afterEach, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { receiptFeed } from './receipt-feed'
import { registerDesktopReceipts } from './desktop-cli-receipts'
import type { ReceiptTarget } from '../../agent-cli-update/desktop-receipt-inbox'
import { subscribeRuntimeEnvironmentForDocument } from '../runtime-environments/subscriptions/runtime-environment-document-subscription'

const mocks = vi.hoisted(() => ({
  connect: vi.fn<(env: string, t?: ReceiptTarget, token?: string) => Promise<void>>(async () => {}),
  invalidate: vi.fn(),
  trusted: false,
  finish: vi.fn(),
  request: vi.fn(),
  generation: 1,
  subscribe: vi.fn(),
  handle: vi.fn()
}))
vi.mock('../../agent-cli-update/agent-cli-update-events', () => ({
  onAgentCliUpdateFinished: mocks.finish
}))
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }))
vi.mock('../ui', () => ({
  isFullTrustUIRendererMainFrame: () => mocks.trusted
}))
vi.mock('../../window/app-window-routing', () => ({
  sendToAllFullWindows: vi.fn()
}))
vi.mock('../../runtime/hosts/platform-probe/host-descriptor', () => ({
  getPublishedHostDescriptor: () => null
}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/profile'
}))
vi.mock('../../agent-cli-update/desktop-receipt-inbox', () => ({
  notSent: new Error('not sent'),
  DesktopReceiptInbox: class {
    connect = mocks.connect
    invalidate = mocks.invalidate
  }
}))
vi.mock('../runtime-environments/connections/runtime-environment-connection-caches', () => ({
  sharedControlConnections: new Map([
    [
      'teammate-view:one',
      {
        connection: {
          isReady: () => true,
          socketGeneration: { peek: () => 1 },
          request: mocks.request
        }
      }
    ],
    [
      'paired',
      {
        connection: {
          isReady: () => true,
          socketGeneration: { peek: () => mocks.generation },
          request: mocks.request
        }
      }
    ]
  ])
}))
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  subscribeRuntimeEnvironment: mocks.subscribe
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => ({ id: 'paired', pairingRevision: 1 })
}))
vi.mock('../runtime-environments/connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  mocks.trusted = false
  delete receiptFeed.status
  delete receiptFeed.finished
})

it('uses only verified capable desktop sockets and the local profile fallback', async () => {
  const status = {
    runtimeId: 'runtime',
    graphStatus: 'ready' as const,
    rendererGraphEpoch: 1,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    hostDescriptor: { installationId: '104d2c04-4152-468d-8651-2180a0c97b9e' },
    capabilities: ['agent-cli-receipts.v1'],
    agentCliReceiptToken: 'token'
  }
  const runtime = {
    getRuntimeId: () => status.runtimeId,
    readStoreInstallationId: async () => 'own',
    getStatus: () => status,
    agentCliAutoUpdate: () => ({ get: async () => ({ token: () => undefined }) })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This fixture implements only the local status, identity and runner methods used by registration.
  const owner = runtime as unknown as OrcaRuntimeService
  mocks.connect.mockRejectedValueOnce(new Error('disk'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  registerDesktopReceipts(owner)
  await Promise.resolve()
  await Promise.resolve()
  expect(mocks.connect.mock.calls[0][1]?.id).toBe('own')
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled())
  mocks.finish.mock.calls[0][0]()
  await vi.waitFor(() => expect(mocks.invalidate).toHaveBeenCalledWith(''))
  expect(mocks.connect).toHaveBeenCalledTimes(2)
  const snapshot: RuntimeHostStatusSnapshot = {
    environmentId: 'paired',
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status
  }
  mocks.connect.mockClear()
  receiptFeed.status?.({ ...snapshot, status: { ...status, capabilities: [] } })
  receiptFeed.status?.({ ...snapshot, status: { ...status, hostDescriptor: undefined } })
  receiptFeed.status?.({ ...snapshot, status: { ...status, runtimeProtocolVersion: 0 } })
  receiptFeed.status?.({ ...snapshot, sharedHost: true })
  receiptFeed.status?.({ ...snapshot, verification: 'checking' })
  receiptFeed.status?.({ ...snapshot, transport: 'connecting' })
  Reflect.deleteProperty(status, 'agentCliReceiptToken')
  receiptFeed.status?.({ ...snapshot, environmentId: 'teammate-view:one' })

  expect(mocks.connect.mock.calls.every(([, t]) => !t)).toBe(true)
  receiptFeed.status?.(snapshot)
  const [, target, token] = mocks.connect.mock.calls.at(-1)!
  expect(token).toBe('token')
  expect(target?.id).toBe(status.hostDescriptor.installationId)
  mocks.request.mockResolvedValue({
    ok: true,
    _meta: { runtimeId: status.runtimeId },
    result: { token, receipts: [] }
  })
  await target?.call()
  expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
    'agentCliUpdate.autoReceipts',
    undefined,
    15000,
    undefined,
    undefined,
    expect.objectContaining({ idlePassive: true })
  )
  mocks.request.mockRejectedValueOnce(new Error('queue closed'))
  await expect(target?.call()).rejects.toThrow('not sent')
  mocks.request.mockImplementationOnce(async (...args) => {
    args[5].onDispatched()
    throw new Error('lost reply')
  })
  await expect(target?.call()).rejects.toThrow('lost reply')
  mocks.generation++
  expect(target?.current()).toBe(false)
  expect(() => mocks.request.mock.calls[0][5].beforeSend()).toThrow('changed')
  expect(() => mocks.handle.mock.calls[0][1]({}, 'retry')).toThrow('Desktop required')
  mocks.trusted = true
  expect(() => mocks.handle.mock.calls[0][1]({}, 'mute', 'no')).toThrow(
    'Invalid CLI receipt action'
  )
})

it('taps the existing document stream and stops on retirement without opening a replacement', async () => {
  const finished = vi.fn()
  receiptFeed.finished = finished
  const lifetime = new AbortController()
  const close = vi.fn()
  mocks.subscribe.mockResolvedValue({ close, requestId: '1' })
  const send = vi.fn()
  await subscribeRuntimeEnvironmentForDocument(
    {
      getUserDataPath: () => '/profile',
      remoteRuntimeSubscriptions: new Map(),
      pendingSubscriptions: new Map(),
      recordLayoutFrame: vi.fn()
    },
    {
      hostId: 1,
      isCurrent: () => true,
      isGone: () => false,
      send,
      watchRetirement: () => ({ signal: lifetime.signal, dispose: vi.fn() })
    },
    { selector: 'paired', method: 'runtime.clientEvents.subscribe' }
  )
  const event = mocks.subscribe.mock.calls[0][5].onEvent
  const emit = (type: string) =>
    event({
      type: 'response',
      response: { id: '1', ok: true, result: { type }, _meta: { runtimeId: 'runtime' } }
    })
  emit('ready')
  emit('agentCliUpdateFinished')
  expect(finished).toHaveBeenCalledExactlyOnceWith('paired')
  expect(send).toHaveBeenCalledTimes(2)
  lifetime.abort()
  emit('agentCliUpdateFinished')
  expect(finished).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledOnce()
  expect(mocks.subscribe).toHaveBeenCalledOnce()
})
