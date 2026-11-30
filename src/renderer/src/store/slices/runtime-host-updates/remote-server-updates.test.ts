import { afterEach, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateSupport
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { isRemoteServerUpdateActionable } from './remote-server-update-eligibility'
import { getRemoteServerEntryHelp } from '@/components/settings/runtime-environments/updates/remote-server-update-entry-copy'

const HOST = 'fixture-host'
const SUPPORT: RemoteServerUpdateSupport = {
  automatic: true,
  installMode: 'interactive',
  reason: 'available'
}

/** `realCatalog` keeps the store's own request-ordered catalog admission; otherwise every list is admitted as is. */
function setup({ realCatalog = false }: { realCatalog?: boolean } = {}) {
  const store = createTestStore()
  if (!realCatalog) {
    store.setState({
      setRuntimeEnvironments: (environments) => {
        store.setState({ runtimeEnvironments: [...environments] })
        return true
      }
    })
  }
  const response = createCompatibleRuntimeStatusResponse()
  const call = vi.fn().mockRejectedValue(new Error('Fixture download unavailable'))
  const list = vi.fn().mockResolvedValue([publicRuntimeEnvironment({ id: HOST })])
  const getStatus = vi.fn(async () => ({
    ...response,
    result: {
      ...response.result,
      appVersion: '1.4.270',
      capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: SUPPORT
    }
  }))
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: { list, getStatus, call },
      updater: { getVersion: async () => '1.4.276' }
    }
  })
  return { state: store.getState, call, list, getStatus }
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

it('keeps a failed one-off RC diagnostic across idle opens while the offer and Start use stable', async () => {
  const { state, call } = setup()
  call.mockResolvedValueOnce({
    ok: true,
    result: { status: { state: 'available', version: '1.4.277-rc.1' } }
  })
  const oneOff = await state().refreshRemoteServerUpdates({ includePrerelease: true })
  await state().startRemoteServerUpdates([HOST], oneOff)
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject({
    phase: 'failed',
    targetVersion: '1.4.277-rc.1',
    error: 'Fixture download unavailable'
  })

  state().setRemoteServerUpdateDialogOpen(true)
  const diagnosticWithStableOffer = {
    phase: 'failed',
    error: 'Fixture download unavailable',
    failedTargetVersion: '1.4.277-rc.1',
    targetVersion: '1.4.276'
  }
  // Exactly what an idle dialog open runs: a passive full join, then its own full pass; twice.
  let check = await state().refreshRemoteServerUpdates(undefined, { joinInFlight: 'full' })
  check = await state().refreshRemoteServerUpdates()
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject(diagnosticWithStableOffer)
  check = await state().refreshRemoteServerUpdates(undefined, { joinInFlight: 'full' })
  check = await state().refreshRemoteServerUpdates()
  const entry = state().remoteServerUpdates.get(HOST)!
  expect(entry).toMatchObject(diagnosticWithStableOffer)
  expect(entry.checkOptions).toBeUndefined()
  expect(getRemoteServerEntryHelp(entry)).toBe('v1.4.277-rc.1 · Fixture download unavailable')

  call.mockClear()
  await state().startRemoteServerUpdates([HOST], check)
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      params: { includePrerelease: false, includePerfPrerelease: false }
    })
  )
  // The new attempt replaces the old diagnostic: its own failure is on the stable target.
  const retried = state().remoteServerUpdates.get(HOST)!
  expect(retried).toMatchObject({ phase: 'failed', targetVersion: '1.4.276' })
  expect(retried.failedTargetVersion).toBeUndefined()
})

it('starts a General reopen after the one-off choice is cleared on the stable offer only', async () => {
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
  // Closing the dialog (or folding General) clears the one-off choice.
  state().setRemoteServerUpdateDialogOpen(false)
  expect(state().remoteServerUpdateCheckOptions).toBeNull()

  // The first General reopen: a routine check that keeps failure details.
  const check = await state().refreshRemoteServerUpdates(undefined, {
    preserveFailureDetails: true
  })
  const entry = state().remoteServerUpdates.get(HOST)!
  expect(entry).toMatchObject({
    phase: 'failed',
    error: 'Fixture download unavailable',
    failedTargetVersion: '1.4.277-rc.1',
    targetVersion: '1.4.276'
  })
  expect(entry.checkOptions).toBeUndefined()

  call.mockClear()
  await state().startRemoteServerUpdates([HOST], check)
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: 'updater.check',
      params: { includePrerelease: false, includePerfPrerelease: false }
    })
  )
  expect(state().remoteServerUpdates.get(HOST)?.targetVersion).toBe('1.4.276')
})

it('offers no Retry for a kept failure on a host already current on the stable track', async () => {
  const { state, call } = setup()
  // This host already runs the desktop's version, so the default track has nothing newer.
  const runtimeEnvironments = window.api.runtimeEnvironments
  const readStatus = runtimeEnvironments.getStatus
  runtimeEnvironments.getStatus = async (...args: Parameters<typeof readStatus>) => {
    const response = await readStatus(...args)
    return response.ok
      ? { ...response, result: { ...response.result, appVersion: '1.4.276' } }
      : response
  }
  call.mockResolvedValueOnce({
    ok: true,
    result: { status: { state: 'available', version: '1.4.277-rc.1' } }
  })
  const oneOff = await state().refreshRemoteServerUpdates({ includePrerelease: true })
  await state().startRemoteServerUpdates([HOST], oneOff)
  expect(state().remoteServerUpdates.get(HOST)?.phase).toBe('failed')
  state().setRemoteServerUpdateDialogOpen(false)

  const diagnostic = {
    phase: 'failed',
    currentVersion: '1.4.276',
    error: 'Fixture download unavailable',
    failedTargetVersion: '1.4.277-rc.1'
  }
  let check = await state().refreshRemoteServerUpdates(undefined, { preserveFailureDetails: true })
  check = await state().refreshRemoteServerUpdates()
  const entry = state().remoteServerUpdates.get(HOST)!
  expect(entry).toMatchObject(diagnostic)
  // Nothing newer is on offer, so there is no Retry that would only clear the diagnostic.
  expect(isRemoteServerUpdateActionable(entry, undefined)).toBe(false)
  expect(getRemoteServerEntryHelp(entry)).toBe('v1.4.277-rc.1 · Fixture download unavailable')

  call.mockClear()
  await state().startRemoteServerUpdates([HOST], check)
  await state().startRemoteServerUpdates()
  expect(call).not.toHaveBeenCalled()
  expect(state().remoteServerUpdates.get(HOST)).toMatchObject(diagnostic)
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

// Removing the last server leaves an empty admitted catalog. A list requested before that removal
// and answered after it is rejected, and the refresh must not fall back to it: no row comes back
// and no server is probed, with or without a pairing.
it('builds no update work from a list rejected after the last server was removed', async () => {
  const { state, list, getStatus } = setup({ realCatalog: true })
  await state().refreshRemoteServerUpdates()
  expect(state().remoteServerUpdates.has(HOST)).toBe(true)

  let answer!: (rows: ReturnType<typeof publicRuntimeEnvironment>[]) => void
  list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  const refresh = state().refreshRemoteServerUpdates()
  // A later writer publishes the removal of the last server while that list is out.
  expect(state().setRuntimeEnvironments([])).toBe(true)
  expect(state().remoteServerUpdates.has(HOST)).toBe(false)
  getStatus.mockClear()

  answer([publicRuntimeEnvironment({ id: HOST })])
  const check = await refresh

  expect(state().runtimeEnvironments).toEqual([])
  expect(state().remoteServerUpdates.has(HOST)).toBe(false)
  expect(getStatus).not.toHaveBeenCalled()
  expect(check).toMatchObject({ checkedEnvironmentIds: [] })
})
