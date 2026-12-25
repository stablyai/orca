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

it('rejects a superseded check and runs the current check’s track without inheriting a one-off RC', async () => {
  const { state, call } = setup()
  call.mockResolvedValueOnce({
    ok: true,
    result: { status: { state: 'available', version: '1.4.277-rc.1' } }
  })
  const oneOff = await state().refreshRemoteServerUpdates({ includePrerelease: true })
  const defaultCheck = await state().refreshRemoteServerUpdates()
  call.mockClear()

  await state().startRemoteServerUpdates([HOST], oneOff)
  expect(call).not.toHaveBeenCalled()

  await state().startRemoteServerUpdates([HOST], defaultCheck)
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      params: { includePrerelease: false, includePerfPrerelease: false }
    })
  )
})

it('rejects a previously shown update after a newer catalog read fails', async () => {
  const { state, call, list } = setup()
  const shownCheck = await state().refreshRemoteServerUpdates()
  const unavailable = new Error('Fixture catalog unavailable')
  list.mockRejectedValueOnce(unavailable)
  await expect(state().refreshRemoteServerUpdates()).rejects.toBe(unavailable)
  expect(state().remoteServerUpdates.get(HOST)?.targetVersion).toBe('1.4.276')

  await state().startRemoteServerUpdates([HOST], shownCheck)
  expect(call).not.toHaveBeenCalled()
})

it('keeps a failed update and its error across re-checks until an explicit check', async () => {
  const { state, call } = setup()
  const check = await state().refreshRemoteServerUpdates()
  await state().startRemoteServerUpdates([HOST], check)
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('failed')

  // The status bar's failure notice opens the dialog, which re-checks.
  state().setRemoteServerUpdateDialogOpen(true)
  await state().refreshRemoteServerUpdates()
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    targetVersion: '1.4.276',
    error: 'Fixture download unavailable'
  })

  call.mockResolvedValueOnce({
    ok: true,
    result: { status: { state: 'available', version: '1.4.276' } }
  })
  await state().refreshRemoteServerUpdates({ includePrerelease: false })
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({ phase: 'available', error: null })
})

it('uses the displayed stable target when recovery re-checks after a failed one-off RC update', async () => {
  const { state, call } = setup()
  call.mockResolvedValueOnce({
    ok: true,
    result: { status: { state: 'available', version: '1.4.277-rc.1' } }
  })
  const oneOff = await state().refreshRemoteServerUpdates({ includePrerelease: true })
  await state().startRemoteServerUpdates([HOST], oneOff)
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    targetVersion: '1.4.277-rc.1'
  })

  state().setRemoteServerUpdateDialogOpen(true)
  await state().refreshRemoteServerUpdates()
  expect(state().remoteServerUpdates.get(HOST)?.targetVersion).toBe('1.4.276')

  call.mockClear()
  await state().startRemoteServerUpdates([HOST])
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      params: { includePrerelease: false, includePerfPrerelease: false }
    })
  )
})

it('keeps a stable recovery target on its original track after both re-checks fail', async () => {
  const { state, call, list } = setup()
  const stable = await state().refreshRemoteServerUpdates()
  await state().startRemoteServerUpdates([HOST], stable)
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    targetVersion: '1.4.276'
  })

  const unavailable = new Error('Fixture catalog unavailable')
  list.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable)
  await expect(state().refreshRemoteServerUpdates({ includePrerelease: true })).rejects.toBe(
    unavailable
  )
  state().setRemoteServerUpdateDialogOpen(true)
  await expect(state().refreshRemoteServerUpdates()).rejects.toBe(unavailable)
  expect(state().remoteServerUpdates.get(HOST)?.targetVersion).toBe('1.4.276')

  call.mockClear()
  await state().startRemoteServerUpdates([HOST])
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      params: { includePrerelease: false, includePerfPrerelease: false }
    })
  )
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

it('restarts a re-paired server from its own check, dropping the old pairing’s failure', async () => {
  const { state, publish } = setup()
  publish(paired(1))
  const check = await state().refreshRemoteServerUpdates()
  await state().startRemoteServerUpdates([HOST], check)
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('failed')

  publish(paired(2))
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({ phase: 'checking', error: null })
  await vi.waitFor(() => expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('available'))
  expect(state().remoteServerUpdates.get(HOST)?.error).toBeNull()

  publish([])
  expect(state().remoteServerUpdates.has(HOST)).toBe(false)
})

it('checks a re-paired server on the explicit track, and only for its newest pairing', async () => {
  const { state, publish, call, getStatus } = setup()
  publish(paired(1))
  await state().refreshRemoteServerUpdates({ includePrerelease: true })
  const status = await getStatus()
  let releaseOlder = (): void => {}
  const held = new Promise<void>((resolve) => (releaseOlder = resolve))
  getStatus.mockClear()
  getStatus.mockImplementationOnce(() => held.then(() => status))
  call.mockClear()

  publish(paired(2))
  await vi.waitFor(() => expect(getStatus).toHaveBeenCalledTimes(1))
  publish(paired(3))
  await vi.waitFor(() => expect(call).toHaveBeenCalled())
  releaseOlder()
  await new Promise((resolve) => setTimeout(resolve))
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      params: expect.objectContaining({ includePrerelease: true })
    })
  )
})

it('checks a server once when the check itself publishes its re-pair', async () => {
  const { store, state, publish, list, getStatus, getVersion } = setup()
  store.setState({ setRuntimeEnvironments: publish })
  list.mockResolvedValue(paired(1))
  await state().refreshRemoteServerUpdates()
  getStatus.mockClear()
  getVersion.mockClear()

  list.mockResolvedValue(paired(2))
  await state().refreshRemoteServerUpdates()
  await new Promise((resolve) => setTimeout(resolve))
  expect(getVersion).toHaveBeenCalledTimes(1)
  expect(getStatus).toHaveBeenCalledTimes(1)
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

it('re-checks a re-paired server on its own store’s track, not on another store’s running check', async () => {
  const { state, list, call } = setup()
  const other = createTestStore()
  const publishOther = other.getState().setRuntimeEnvironments
  publishOther(paired(1))
  await other.getState().refreshRemoteServerUpdates()
  let releaseList = (): void => {}
  list.mockImplementationOnce(
    () => new Promise((resolve) => (releaseList = () => resolve(paired(1))))
  )
  const rcCheck = state().refreshRemoteServerUpdates({ includePrerelease: true })
  call.mockClear()

  publishOther(paired(2))
  await vi.waitFor(() =>
    expect(other.getState().remoteServerUpdates.get(HOST)?.phase).toBe('available')
  )
  expect(call).not.toHaveBeenCalled()
  releaseList()
  await rcCheck
})

it('settles a re-paired server’s row when the client version read fails', async () => {
  const { state, publish, getVersion } = setup()
  publish(paired(1))
  await state().refreshRemoteServerUpdates()
  getVersion.mockRejectedValueOnce(new Error('Fixture version unavailable'))

  publish(paired(2))
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('checking')
  await vi.waitFor(() =>
    expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
      phase: 'offline',
      error: 'Fixture version unavailable'
    })
  )
})

it('runs a re-check requested during an update once the update ends, with no surface waiting', async () => {
  const { state, list, call } = setup()
  const check = await state().refreshRemoteServerUpdates()
  list.mockClear()
  call.mockImplementationOnce(async () => {
    state().requestRemoteServerUpdatesRecheck()
    expect(list).not.toHaveBeenCalled()
    throw new Error('Fixture download unavailable')
  })

  await state().startRemoteServerUpdates([HOST], check)
  await vi.waitFor(() => expect(state().remoteServerUpdatesChecking).toBe(false))
  expect(list).toHaveBeenCalledTimes(1)
  expect(state().remoteServerUpdatesRecheckOwed).toBe(false)
})

it('keeps a running update’s result when an out-of-order list briefly reverts its pairing', async () => {
  const { state, publish, call } = setup()
  publish(paired(2))
  const check = await state().refreshRemoteServerUpdates()
  call.mockImplementationOnce(async () => {
    publish(paired(1))
    publish(paired(2))
    throw new Error('Fixture download unavailable')
  })

  await state().startRemoteServerUpdates([HOST], check)
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    error: 'Fixture download unavailable'
  })
})

it('keeps a queued server’s row and result when a list reverts its pairing while others update', async () => {
  const { state, publish, list, call } = setup()
  const ids = ['fixture-host-a', 'fixture-host-b', 'fixture-host-c']
  const servers = (pairingRevision: number) =>
    ids.map((id) => publicRuntimeEnvironment({ id, pairingRevision }))
  list.mockResolvedValue(servers(2))
  publish(servers(2))
  const check = await state().refreshRemoteServerUpdates()
  call.mockImplementationOnce(async () => {
    expect(state().remoteServerUpdates.get(ids[2])?.phase).toBe('queued')
    publish(servers(1))
    publish(servers(2))
    throw new Error('Fixture download unavailable')
  })

  await state().startRemoteServerUpdates(ids, check)
  for (const id of ids) {
    expect(state().remoteServerUpdates.get(id)).toMatchObject({
      phase: 'failed',
      error: 'Fixture download unavailable'
    })
  }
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

it('updates an SSH-managed server over SSH, holds it for terminals, and sends Update anyway only from its own row', async () => {
  const { state, call, list, getStatus } = setup()
  list.mockResolvedValue([
    publicRuntimeEnvironment({
      id: HOST,
      orcadDeployment: { sshTargetId: 'ssh-1', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
    })
  ])
  const response = createCompatibleRuntimeStatusResponse()
  getStatus.mockResolvedValue({
    ...response,
    result: {
      ...response.result,
      appVersion: '1.4.214',
      capabilities: [],
      remoteUpdateSupport: {
        automatic: false,
        installMode: 'interactive',
        reason: 'updater-unavailable'
      }
    }
  })
  const checkedOffer = {
    offerId: 'checked-offer',
    sshTargetId: 'ssh-1',
    sshTargetGeneration: 1,
    pairingRevision: 1,
    disconnectRevision: '[0,0]',
    incumbentVersion: 'build-a'
  }
  const managedStatus = vi.fn(async () => ({
    activeVersion: 'build-a',
    recovery: null,
    migration: null,
    deferredUpdate: null,
    updateOffer: checkedOffer,
    availableUpdate: 'build-b'
  }))
  const update = vi.fn().mockResolvedValueOnce({
    outcome: 'deferred',
    candidateVersion: 'build-b',
    code: 'orcad_update_terminals_running',
    reason: 'terminals running',
    forceable: true,
    liveTerminals: 2
  })
  Reflect.set(window.api.runtimeEnvironments, 'managedOrcad', { getStatus: managedStatus, update })

  const check = (await state().refreshRemoteServerUpdates())!
  expect(managedStatus).toHaveBeenCalledWith({ selector: HOST, terminalCensus: false })
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'available',
    currentVersion: '1.4.214',
    targetVersion: '1.4.276'
  })

  await state().startRemoteServerUpdates([HOST], check)
  expect(update).toHaveBeenCalledExactlyOnceWith({ selector: HOST, offer: checkedOffer })
  expect(managedStatus).toHaveBeenCalledTimes(1)
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'available',
    updateAnyway: { incumbentVersion: 'build-a' },
    error: '2 live terminals will reconnect after restart.'
  })

  // Update all never grants the row's consent.
  await state().startRemoteServerUpdates(undefined, check)
  expect(update).toHaveBeenCalledOnce()

  // A reopened dialog never grants consent from the host's stored, possibly stale hold.
  const deferral = await update.mock.results[0]!.value
  managedStatus.mockResolvedValue({
    activeVersion: 'build-a',
    recovery: null,
    migration: null,
    deferredUpdate: { ...deferral, deferredAt: '2026-01-01T00:00:00.000Z' },
    updateOffer: checkedOffer,
    availableUpdate: 'build-b'
  })
  let reopened = (await state().refreshRemoteServerUpdates())!
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({ phase: 'available', error: null })
  expect(state().remoteServerUpdates.get(HOST)?.updateAnyway).toBeUndefined()
  update.mockResolvedValueOnce(deferral)
  await state().startRemoteServerUpdates([HOST], reopened, { updateAnyway: true })
  expect(update).toHaveBeenLastCalledWith({ selector: HOST, offer: checkedOffer })
  expect(state().remoteServerUpdates.get(HOST)?.updateAnyway).toEqual({
    incumbentVersion: 'build-a'
  })
  reopened = (await state().refreshRemoteServerUpdates())!
  update.mockResolvedValueOnce(deferral)
  await state().startRemoteServerUpdates([HOST], reopened)
  expect(update).toHaveBeenCalledTimes(3)

  update.mockResolvedValueOnce({ outcome: 'updated', environment: {}, activeVersion: 'build-b' })
  await state().startRemoteServerUpdates([HOST], reopened, { updateAnyway: true })
  expect(update).toHaveBeenLastCalledWith({
    selector: HOST,
    offer: checkedOffer,
    pastLiveTerminals: { incumbentVersion: 'build-a' }
  })
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({ phase: 'updated', error: null })
  expect(state().remoteServerUpdates.get(HOST)?.updateAnyway).toBeUndefined()
  expect(call).not.toHaveBeenCalled()

  // Another desktop updated the host after this check: the row takes the host's new version.
  const stale = (await state().refreshRemoteServerUpdates())!
  update.mockResolvedValueOnce({
    outcome: 'already-current',
    environment: {},
    activeVersion: 'build-b'
  })
  getStatus.mockResolvedValue({
    ...response,
    result: {
      ...response.result,
      runtimeId: 'runtime-after',
      appVersion: '1.4.276',
      capabilities: [],
      remoteUpdateSupport: {
        automatic: false,
        installMode: 'interactive',
        reason: 'updater-unavailable'
      }
    }
  })
  await state().startRemoteServerUpdates([HOST], stale)
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'current',
    currentVersion: '1.4.276',
    runtimeId: 'runtime-after'
  })
})
