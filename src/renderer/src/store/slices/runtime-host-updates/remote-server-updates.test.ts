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

function setup() {
  const store = createTestStore()
  store.setState({ setRuntimeEnvironments: () => {} })
  const response = createCompatibleRuntimeStatusResponse()
  const call = vi.fn().mockRejectedValue(new Error('Fixture download unavailable'))
  const list = vi.fn().mockResolvedValue([publicRuntimeEnvironment({ id: HOST })])
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        list,
        getStatus: async () => ({
          ...response,
          result: {
            ...response.result,
            appVersion: '1.4.270',
            capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
            remoteUpdateSupport: SUPPORT
          }
        }),
        call
      },
      updater: { getVersion: async () => '1.4.276' }
    }
  })
  return { store, state: store.getState, call, list }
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

it('keeps the failure from a completed batch on a passive re-check of the same target', async () => {
  const { state } = setup()
  const check = await state().refreshRemoteServerUpdates()
  await state().startRemoteServerUpdates([HOST], check)
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('failed')

  await state().refreshRemoteServerUpdates(undefined, { preserveFailureDetails: true })
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    targetVersion: '1.4.276',
    error: 'Fixture download unavailable'
  })

  await state().refreshRemoteServerUpdates()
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

it('stops recording an update whose server was re-paired, then checks the new pairing', async () => {
  const { store, state, call } = setup()
  const paired = (pairingRevision: number) => [
    publicRuntimeEnvironment({ id: HOST, pairingRevision })
  ]
  store.setState({ runtimeEnvironments: paired(1) })
  const check = await state().refreshRemoteServerUpdates()
  call.mockImplementationOnce(async () => {
    store.setState({ runtimeEnvironments: paired(2) })
    throw new Error('Fixture pairing changed')
  })

  await state().startRemoteServerUpdates([HOST], check)
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ method: 'updater.check', expectedEnvironmentPairingRevision: 1 })
  )
  // The old run's failure is never recorded; the follow-up check describes the new pairing.
  expect(state().remoteServerUpdates.get(HOST)?.phase).not.toBe('failed')
  await vi.waitFor(() => expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('available'))
})
