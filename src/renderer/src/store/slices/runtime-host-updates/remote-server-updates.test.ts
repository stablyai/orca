import { afterEach, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateSupport
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'

const HOST = 'fixture-host'
const SUPPORT: RemoteServerUpdateSupport = {
  automatic: true,
  installMode: 'interactive',
  reason: 'available'
}

const paired = (pairingRevision: number) => [
  publicRuntimeEnvironment({ id: HOST, pairingRevision })
]

function setup() {
  const store = createTestStore()
  const publish = store.getState().setRuntimeEnvironments
  store.setState({ setRuntimeEnvironments: () => {} })
  const response = createCompatibleRuntimeStatusResponse()
  let hostRuntimeId = response.result.runtimeId
  const call = vi.fn().mockRejectedValue(new Error('Fixture download unavailable'))
  const list = vi.fn().mockResolvedValue([publicRuntimeEnvironment({ id: HOST })])
  const getStatus = vi.fn(async () => ({
    ...response,
    result: {
      ...response.result,
      runtimeId: hostRuntimeId,
      appVersion: '1.4.270',
      capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: SUPPORT
    }
  }))
  const getVersion = vi.fn(async () => '1.4.276')
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        list,
        getStatus,
        call
      },
      updater: { getVersion }
    }
  })
  const setHostRuntimeId = (next: string) => {
    hostRuntimeId = next
  }
  return {
    store,
    state: store.getState,
    publish,
    call,
    list,
    getStatus,
    getVersion,
    setHostRuntimeId
  }
}

afterEach(() => vi.unstubAllGlobals())

it('does not start an update on a server that has revoked this pairing', async () => {
  const { store, state, call } = setup()
  const check = await state().refreshRemoteServerUpdates()
  store.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        HOST,
        {
          status: null,
          checkedAt: 0,
          snapshot: {
            environmentId: HOST,
            pairingRevision: 1,
            sequence: 1,
            checkedAt: 0,
            status: null,
            verification: 'blocked',
            blockedReason: 'access-revoked',
            transport: 'ready'
          }
        }
      ]
    ])
  })

  await state().startRemoteServerUpdates([HOST], check)
  expect(call).not.toHaveBeenCalled()
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('available')
})

it('records nothing more from an update whose server is re-paired while it runs', async () => {
  const { state, publish, call } = setup()
  publish(paired(1))
  const check = await state().refreshRemoteServerUpdates()
  call.mockImplementationOnce(async () => {
    publish(paired(2))
    // The new pairing's own check lands first; the old run then fails.
    await vi.waitFor(() => expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('available'))
    throw new Error('Fixture pairing changed')
  })

  await state().startRemoteServerUpdates([HOST], check)
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ method: 'updater.check', expectedEnvironmentPairingRevision: 1 })
  )
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({ phase: 'available', error: null })
})

it('drops a check result that arrives after its server was re-paired, and re-checks it on the running check’s track', async () => {
  const { state, publish, call, getStatus } = setup()
  publish(paired(1))
  await state().refreshRemoteServerUpdates({ includePrerelease: true })
  call.mockClear()
  let failOldProbe = (): void => {}
  getStatus.mockImplementationOnce(
    () =>
      new Promise((_, reject) => (failOldProbe = () => reject(new Error('Fixture old pairing'))))
  )
  const oldCheck = state().refreshRemoteServerUpdates()
  await vi.waitFor(() => expect(getStatus).toHaveBeenCalledTimes(2))

  publish(paired(2))
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('checking')
  await vi.waitFor(() => expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('available'))
  failOldProbe()
  await oldCheck
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('available')
  // The default check was running, so the earlier RC track was not used for the new pairing.
  expect(call).not.toHaveBeenCalled()
})

it('binds desktop updater mutations to expectedEnvironmentRuntimeId with zero pre-check getStatus and clears failure on re-check', async () => {
  const { state, call, setHostRuntimeId } = setup()
  const check = await state().refreshRemoteServerUpdates()
  const checkedRuntimeId = state().remoteServerUpdates.get(HOST)?.runtimeId
  expect(checkedRuntimeId).toBeTruthy()
  call.mockResolvedValueOnce({
    ok: false,
    error: {
      code: 'runtime_environment_changed',
      message: 'Runtime environment identity changed; refresh and try again'
    }
  })

  await state().startRemoteServerUpdates([HOST], check)
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      expectedEnvironmentRuntimeId: checkedRuntimeId
    })
  )
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    error: 'This server restarted since it was checked. Check again before retrying.'
  })

  setHostRuntimeId('runtime-restarted')
  await state().refreshRemoteServerUpdates()
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'available',
    runtimeId: 'runtime-restarted',
    error: null
  })
})

it('runs updates for different servers independently while blocking re-entry per server', async () => {
  const store = createTestStore()
  store.setState({ setRuntimeEnvironments: () => {} })
  const response = createCompatibleRuntimeStatusResponse()
  const statusFor = (id: string) => ({
    ...response,
    result: {
      ...response.result,
      runtimeId: `runtime-${id}`,
      appVersion: '1.4.270',
      capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: SUPPORT
    }
  })
  const listed = [
    publicRuntimeEnvironment({ id: 'server-a', name: 'server-a' }),
    publicRuntimeEnvironment({ id: 'server-b', name: 'server-b' })
  ]
  let aDownloading = true
  let rejectBCheck: (error: Error) => void = () => {}
  const bCheckGate = new Promise<never>((_, reject) => (rejectBCheck = reject))
  const updaterResult = (id: string, state: string, percent?: number) => ({
    ok: true,
    result: {
      runtimeId: `runtime-${id}`,
      support: SUPPORT,
      pinnedVersionSupported: true,
      status: { state, version: '1.4.276', ...(percent !== undefined ? { percent } : {}) }
    }
  })
  const call = vi.fn(async (request: { selector: string; method: string }) => {
    if (request.method === 'updater.check') {
      if (request.selector === 'server-b') {
        return bCheckGate
      }
      return updaterResult(request.selector, 'available')
    }
    if (request.method === 'updater.download') {
      return updaterResult(request.selector, 'downloading', 37)
    }
    if (request.method === 'updater.getStatus') {
      if (aDownloading) {
        return updaterResult(request.selector, 'downloading', 37)
      }
      throw new Error('stop fixture download')
    }
    throw new Error(`Unexpected ${request.method}`)
  })
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    api: {
      runtimeEnvironments: {
        list: vi.fn(async () => listed),
        getStatus: vi.fn(async (request: { selector: string }) => statusFor(request.selector)),
        call
      },
      updater: { getVersion: vi.fn(async () => '1.4.276') }
    }
  })

  try {
    const { refreshRemoteServerUpdates, startRemoteServerUpdates } = store.getState()
    const check = await refreshRemoteServerUpdates()
    const aChecks = (): number =>
      call.mock.calls.filter((c) => c[0].selector === 'server-a' && c[0].method === 'updater.check')
        .length
    const runA = startRemoteServerUpdates(['server-a'], check)
    await vi.waitFor(() =>
      expect(store.getState().remoteServerUpdates.get('server-a')).toMatchObject({
        phase: 'downloading',
        progress: 37
      })
    )
    expect(store.getState().remoteServerUpdatesRunning).toBe(true)

    await startRemoteServerUpdates(['server-a'], check)
    expect(aChecks()).toBe(1)

    const runB = startRemoteServerUpdates(['server-b'], check)
    await vi.waitFor(() =>
      expect(
        call.mock.calls.some((c) => c[0].selector === 'server-b' && c[0].method === 'updater.check')
      ).toBe(true)
    )
    rejectBCheck(new Error('server-b unreachable'))
    await runB

    expect(store.getState().remoteServerUpdates.get('server-b')).toMatchObject({ phase: 'failed' })
    expect(store.getState().remoteServerUpdates.get('server-b')?.error).toContain(
      'server-b unreachable'
    )
    expect(store.getState().remoteServerUpdates.get('server-a')?.phase).toBe('downloading')
    expect(store.getState().remoteServerUpdatesRunning).toBe(true)

    aDownloading = false
    await runA
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
