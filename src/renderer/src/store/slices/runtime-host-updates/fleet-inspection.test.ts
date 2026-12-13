import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'

function setup(hostIds: string[] = ['a']) {
  const store = createTestStore()
  store.setState({ setRuntimeEnvironments: () => {} })
  const response = createCompatibleRuntimeStatusResponse()
  const list = vi.fn(async () => hostIds.map((id) => publicRuntimeEnvironment({ id })))
  let inFlight = 0
  let peak = 0
  let gate: Promise<void> = Promise.resolve()
  const getStatus = vi.fn(async (_args: { selector: string }) => {
    peak = Math.max(peak, ++inFlight)
    await gate
    inFlight--
    return {
      ...response,
      result: {
        ...response.result,
        appVersion: '1.4.270',
        capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY],
        remoteUpdateSupport: { automatic: true, installMode: 'interactive', reason: 'available' }
      }
    }
  })
  const call = vi.fn()
  const uiSet = vi.fn(async () => {})
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: { list, getStatus, call },
      updater: { getVersion: vi.fn(async () => '1.4.276') },
      ui: { set: uiSet }
    }
  })
  const readIds = () => getStatus.mock.calls.map(([args]) => args.selector)
  const hold = () => {
    let release = () => {}
    gate = new Promise((resolve) => (release = resolve))
    return () => {
      gate = Promise.resolve()
      release()
    }
  }
  return { state: store.getState, list, call, uiSet, readIds, hold, peak: () => peak }
}

afterEach(() => vi.unstubAllGlobals())

describe('fleet inspection', () => {
  it('compares every refresh against the latched offer, so a background check keeps rows behind it', async () => {
    const { state } = setup()
    state().setUpdateStatus({ state: 'available', version: '1.4.280', changelog: null })
    await state().refreshRemoteServerUpdates()
    expect(state().remoteServerUpdates.get('a')?.targetVersion).toBe('1.4.280')

    state().setUpdateStatus({ state: 'checking' })
    await state().refreshRemoteServerUpdates()
    expect(state().remoteServerUpdates.get('a')?.targetVersion).toBe('1.4.280')

    state().setUpdateStatus({ state: 'not-available' })
    await state().refreshRemoteServerUpdates()
    expect(state().remoteServerUpdates.get('a')?.targetVersion).toBe('1.4.276')
  })

  it('reads status once per target and host set, and never checks', async () => {
    const { state, list, call } = setup()
    await state().requestFleetInspection('a')
    await state().requestFleetInspection('a')
    expect(list).toHaveBeenCalledOnce()
    expect(state().lastInspectedFleetKey).toEqual({ target: '1.4.276', hostSetKey: 'a' })

    state().setUpdateStatus({ state: 'available', version: '1.4.280', changelog: null })
    await state().requestFleetInspection('a')
    expect(list).toHaveBeenCalledTimes(2)
    expect(call).not.toHaveBeenCalled()
  })

  it('keeps a trigger that arrives during a check and runs it once the check settles', async () => {
    const { state, list, hold } = setup()
    const release = hold()
    const running = state().refreshRemoteServerUpdates()
    await vi.waitFor(() => expect(state().remoteServerUpdatesChecking).toBe(true))

    await state().requestFleetInspection('a')
    expect(state().lastInspectedFleetKey).toBeNull()
    expect(state().pendingFleetInspection).toEqual({ target: '1.4.276', hostSetKey: 'a' })

    release()
    await running
    // The check that was running began before the trigger, so the owed re-check covers it.
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(state().lastInspectedFleetKey).toEqual({ target: '1.4.276', hostSetKey: 'a' })
    )
    expect(state().pendingFleetInspection).toBeNull()
  })

  it('reads only a host that joins an inspected set', async () => {
    const { state, readIds } = setup(['a', 'b'])
    await state().requestFleetInspection('a')
    expect(readIds().sort()).toEqual(['a', 'b'])

    await state().requestFleetInspection('a\nb')
    expect(readIds().sort()).toEqual(['a', 'b', 'b'])
    await state().requestFleetInspection('b')
    expect(readIds()).toHaveLength(3)
  })

  it('reads at most four servers at a time', async () => {
    const { state, hold, peak } = setup(['a', 'b', 'c', 'd', 'e', 'f'])
    const release = hold()
    const running = state().requestFleetInspection('a\nb\nc\nd\ne\nf')
    await vi.waitFor(() => expect(peak()).toBe(4))
    release()
    await running
    expect(peak()).toBe(4)
    expect(state().remoteServerUpdates.size).toBe(6)
  })

  it('does nothing in a paired web window', async () => {
    const { state, list } = setup()
    vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
    await state().requestFleetInspection('a')
    expect(list).not.toHaveBeenCalled()
  })

  it('persists and hydrates the dismissed remote update target', () => {
    const { state, uiSet } = setup()
    state().dismissRemoteUpdate('1.4.280')
    expect(uiSet).toHaveBeenCalledWith({ dismissedRemoteUpdateTarget: '1.4.280' })
    expect(state().dismissedRemoteUpdateTarget).toBe('1.4.280')

    state().hydratePersistedUI({ ...getDefaultUIState(), dismissedRemoteUpdateTarget: '1.4.281' })
    expect(state().dismissedRemoteUpdateTarget).toBe('1.4.281')
    state().hydratePersistedUI({ ...getDefaultUIState(), dismissedRemoteUpdateTarget: undefined })
    expect(state().dismissedRemoteUpdateTarget).toBeNull()
  })
})
