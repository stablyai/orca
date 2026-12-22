// E9: a browser-host lease never dials a WSL host again once its Orca stopped it idle. Each dial
// spawns wsl.exe through the loopback bridge, which could boot the distro with no one asking.
import { beforeEach, expect, it, vi } from 'vitest'
import type { RemoteRuntimeTransportSubscriptionCallbacks } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import {
  ORCAD_IDLE_STOP_CLOSE_CODE,
  ORCAD_STOPPING_CLOSE_CODE,
  ORCAD_STOPPING_CLOSE_REASON
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'

const mocks = vi.hoisted(() => ({
  idleStopped: false,
  subscribe: vi.fn(),
  callbacks: new Array<{ onClose?: (closeCode?: number, closeReason?: string) => void }>()
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-idle-stop', () => ({
  isWslHostIdleStopped: () => mocks.idleStopped
}))
vi.mock('../../../ipc/runtime-environments/shared-host-folder-scope', () => ({
  subscribePreparedRemoteRuntimeTransport: mocks.subscribe
}))

const { PairedRuntimeBrowserHostLeaseConnection } =
  await import('./paired-runtime-browser-host-lease-connection')
const { isRecoverableBrowserHostLeaseError } = await import('./browser-host-admission-recovery')

function connection(reconnect: boolean) {
  const onFailure = vi.fn()
  const lease = new PairedRuntimeBrowserHostLeaseConnection({
    lease: {
      environmentId: 'wsl:ubuntu',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dial is mocked.
      connection: {} as never,
      authorityRuntimeId: 'runtime-1',
      browserHostClientId: 'client-1',
      hostCapabilities: []
    },
    reconnect,
    timeoutMs: 1_000,
    expectedAuthority: null,
    onReady: vi.fn(),
    onCommand: vi.fn(),
    onFailure,
    onCleanupError: vi.fn()
  })
  return { lease, onFailure }
}

beforeEach(() => {
  mocks.idleStopped = false
  mocks.callbacks.length = 0
  mocks.subscribe.mockReset()
  mocks.subscribe.mockImplementation(
    async (
      _selector: string,
      _connection: unknown,
      _method: string,
      _params: unknown,
      _timeoutMs: number,
      callbacks: RemoteRuntimeTransportSubscriptionCallbacks
    ) => {
      mocks.callbacks.push(callbacks)
      return { close: vi.fn() }
    }
  )
})

it.each([true, false])(
  'never dials a WSL host its Orca stopped idle (reconnect: %s), and ends the lease',
  async (reconnect) => {
    mocks.idleStopped = true
    const { lease, onFailure } = connection(reconnect)
    await expect(lease.start()).rejects.toMatchObject({ code: 'runtime_idle_stopped' })
    expect(mocks.subscribe).not.toHaveBeenCalled()
    expect(isRecoverableBrowserHostLeaseError(onFailure.mock.calls[0]![1])).toBe(false)
  }
)

it.each([
  [ORCAD_IDLE_STOP_CLOSE_CODE, 'orcad stopped idle'],
  [ORCAD_STOPPING_CLOSE_CODE, ORCAD_STOPPING_CLOSE_REASON]
])('ends the lease, rather than reconnecting, on an idle-stop close (%s)', async (code, reason) => {
  const { lease, onFailure } = connection(false)
  void lease.start().catch(() => undefined)
  await vi.waitFor(() => expect(mocks.callbacks).toHaveLength(1))
  // The socket's capabilities also leave the host free to idle while the lease is attached.
  expect(mocks.subscribe.mock.calls[0]![6].clientCapabilities).toContain(
    'client.idle-passive-control.v1'
  )
  mocks.callbacks[0]!.onClose?.(code, reason)
  expect(onFailure).toHaveBeenCalledTimes(1)
  expect(isRecoverableBrowserHostLeaseError(onFailure.mock.calls[0]![1])).toBe(false)
})

it('still reconnects after any other close, such as a dropped link', async () => {
  const { lease, onFailure } = connection(false)
  void lease.start().catch(() => undefined)
  await vi.waitFor(() => expect(mocks.callbacks).toHaveLength(1))
  mocks.callbacks[0]!.onClose?.(ORCAD_STOPPING_CLOSE_CODE, 'service restart')
  expect(isRecoverableBrowserHostLeaseError(onFailure.mock.calls[0]![1])).toBe(true)
})
