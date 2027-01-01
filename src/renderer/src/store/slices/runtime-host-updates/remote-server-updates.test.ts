import { afterEach, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateSupport
} from '#shared/remote-runtime/host-catalog/remote-server-update'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { classifyRemoteServerUpdateErrorReason } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { RemoteServerUpdaterStatusError } from '#shared/remote-runtime/host-updates/remote-server-updater-polling'
import { remoteOutcomesEventSchemas } from '#shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import { useAppStore } from '@/store/index'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { checkingRemoteServerUpdateEntry } from '#shared/remote-runtime/host-updates/remote-server-update-checking-entry'
import { followWaitingEntry } from './remote-server-update-store-transport'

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

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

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

it('retries a failed server while its batch still updates another, and keeps that retry pinned once the batch ends', async () => {
  const { state, publish, call, list } = setup()
  const servers = (retriedRevision: number) => [
    publicRuntimeEnvironment({ id: 'server-a', name: 'server-a', pairingRevision: 2 }),
    publicRuntimeEnvironment({
      id: 'server-b',
      name: 'server-b',
      pairingRevision: retriedRevision
    })
  ]
  publish(servers(2))
  list.mockResolvedValue(servers(2))
  const check = await state().refreshRemoteServerUpdates()
  const failChecks = new Map<string, () => void>()
  call.mockImplementation(
    ({ selector }: { selector: string }) =>
      new Promise((_, reject) =>
        failChecks.set(selector, () => reject(new Error('Fixture download unavailable')))
      )
  )
  const checksSentTo = (id: string) =>
    call.mock.calls.filter(([request]) => request.selector === id).length

  const batch = state().startRemoteServerUpdates(undefined, check)
  failChecks.get('server-b')?.()
  await vi.waitFor(() => expect(state().remoteServerUpdates.get('server-b')?.phase).toBe('failed'))

  const retry = state().startRemoteServerUpdates(['server-b'], check)
  await state().startRemoteServerUpdates(['server-a', 'server-b'], check)
  expect(checksSentTo('server-a')).toBe(1)
  expect(checksSentTo('server-b')).toBe(2)

  failChecks.get('server-a')?.()
  await batch
  expect(state().remoteServerUpdatesRunning).toBe(true)
  const retried = state().remoteServerUpdates.get('server-b')
  // An out-of-order catalog must not reset the row the retry is still updating.
  publish(servers(1))
  expect(state().remoteServerUpdates.get('server-b')).toBe(retried)

  failChecks.get('server-b')?.()
  await retry
  expect(state().remoteServerUpdates.get('server-b')?.phase).toBe('failed')
  expect(state().remoteServerUpdatesRunning).toBe(false)
})

it('classifies releaseNotReady and requested-version-unavailable errors with schema-valid telemetry reasons', () => {
  const releaseGap = classifyRemoteServerUpdateErrorReason(
    new RemoteServerUpdaterStatusError({
      state: 'error',
      ...updaterCodedMessage('releaseNotReady'),
      retryable: true
    }),
    'checking-update',
    false
  )
  const unavailable = classifyRemoteServerUpdateErrorReason(
    new Error('remote_update_requested_version_unavailable'),
    'checking-update',
    false
  )
  const structuredUnavailable = classifyRemoteServerUpdateErrorReason(
    new RuntimeRpcCallError({
      id: 'rpc-1',
      ok: false,
      error: {
        code: 'remote_update_requested_version_unavailable',
        message: 'The requested Orca version is not available for this server.'
      }
    }),
    'checking-update',
    false
  )

  expect(releaseGap).toBe('release_not_ready')
  expect(unavailable).toBe('requested_version_unavailable')
  expect(structuredUnavailable).toBe('requested_version_unavailable')
  for (const reason of [releaseGap, unavailable, structuredUnavailable]) {
    expect(
      remoteOutcomesEventSchemas.remote_server_update_result.safeParse({
        source: 'supervised_orcad',
        result: 'failed',
        reason
      }).success
    ).toBe(true)
  }
})

/** A row waiting for a chat move on a server that `online` connects and disconnects. */
function setupWaiting() {
  vi.useFakeTimers()
  const { result } = createCompatibleRuntimeStatusResponse()
  const { runtimeId } = result
  const answer = (status: object) => ({ ok: true, result: { status, runtimeId } })
  const call = vi
    .fn()
    .mockResolvedValue(
      answer({ state: 'error', message: 'Waits', messageCode: 'chatMoveInstallHeld' })
    )
  vi.stubGlobal('window', { setTimeout, api: { runtimeEnvironments: { call } } })
  const { getState, setState } = useAppStore
  const [environment] = paired(1)
  const waiting = {
    ...checkingRemoteServerUpdateEntry(environment!),
    runtimeId,
    phase: 'waiting' as const,
    error: 'Waits'
  }
  setState({
    runtimeEnvironments: [environment!],
    runtimeEnvironmentCatalogHydrated: true,
    remoteServerUpdates: new Map([[HOST, waiting]])
  })
  const online = (sequence: number, up: boolean) =>
    getState().applyRuntimeHostStatusSnapshot({
      environmentId: HOST,
      pairingRevision: 1,
      sequence,
      checkedAt: sequence,
      status: result,
      verification: up ? 'verified' : 'unavailable',
      transport: up ? 'ready' : 'disconnected'
    })
  return { call, answer, waiting, online, getState, setState }
}

it('asks a waiting server nothing while it is offline, and at once when it is back', async () => {
  const { call, answer, waiting, online, getState, setState } = setupWaiting()
  online(1, true)
  void followWaitingEntry(getState, setState, waiting)
  await vi.advanceTimersByTimeAsync(5000)
  expect(call).toHaveBeenCalledTimes(1)

  online(2, false)
  call.mockRejectedValue(new Error('Fixture server offline'))
  await vi.advanceTimersByTimeAsync(30 * 5000)
  expect(call).toHaveBeenCalledTimes(1)
  expect(getState().remoteServerUpdates.get(HOST)?.phase).toBe('waiting')

  call.mockResolvedValue(answer({ state: 'downloaded', version: '1.4.276' }))
  online(3, true)
  await vi.advanceTimersByTimeAsync(0)
  expect(call).toHaveBeenCalledTimes(2)
  expect(getState().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'available',
    error: null
  })
})

it('stops watching for an offline server once its row was replaced or removed', async () => {
  const { waiting, online, getState, setState } = setupWaiting()
  // Later than what the tests above told this shared store.
  online(10, false)
  let evaluated = 0
  setState({
    wslHostStatuses: {
      get [HOST]() {
        evaluated += 1
        return undefined!
      }
    }
  })
  const evaluationsPerCatalog = () => {
    evaluated = 0
    setState({ runtimeEnvironments: [...getState().runtimeEnvironments] })
    return evaluated
  }
  for (let i = 0; i < 30; i++) {
    const row = { ...waiting }
    setState({ remoteServerUpdates: new Map([[HOST, row]]) })
    void followWaitingEntry(getState, setState, row)
    await vi.advanceTimersByTimeAsync(5000)
  }
  expect(evaluationsPerCatalog()).toBe(1)
  setState({ remoteServerUpdates: new Map([[HOST, { ...waiting }]]) })
  expect(evaluationsPerCatalog()).toBe(0)

  const last = { ...waiting }
  setState({ remoteServerUpdates: new Map([[HOST, last]]) })
  void followWaitingEntry(getState, setState, last)
  await vi.advanceTimersByTimeAsync(5000)
  expect(evaluationsPerCatalog()).toBe(1)
  setState({ remoteServerUpdates: new Map() })
  expect(evaluationsPerCatalog()).toBe(0)
})
