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
  const getVersion = vi.fn(async () => '1.4.276')
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: { list, getStatus, call },
      updater: { getVersion },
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
  return {
    store,
    state: store.getState,
    list,
    call,
    uiSet,
    getVersion,
    readIds,
    hold,
    peak: () => peak
  }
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

  it('keeps a trigger that arrives during a check and reads it once the check settles', async () => {
    const { state, list, hold } = setup()
    const release = hold()
    const running = state().refreshRemoteServerUpdates()
    await vi.waitFor(() => expect(state().remoteServerUpdatesChecking).toBe(true))

    await state().requestFleetInspection('a')
    expect(state().lastInspectedFleetKey).toBeNull()
    expect(state().pendingFleetInspection).toEqual({ target: '1.4.276', hostSetKey: 'a' })

    release()
    await running
    // The running check began before the trigger, so the queued trigger reads on its own.
    await vi.waitFor(() =>
      expect(state().lastInspectedFleetKey).toEqual({ target: '1.4.276', hostSetKey: 'a' })
    )
    expect(list).toHaveBeenCalledTimes(2)
    expect(state().pendingFleetInspection).toBeNull()
  })

  it('reads once for concurrent launch triggers and only the joined host after a busy read', async () => {
    const { state, readIds, getVersion, hold } = setup(['a', 'b'])
    const release = hold()
    const first = state().requestFleetInspection('a')
    const duplicate = state().requestFleetInspection('a')
    await vi.waitFor(() => expect(readIds()).toEqual(['a']))
    await duplicate
    await state().requestFleetInspection('a\nb')
    release()
    await first
    await vi.waitFor(() =>
      expect(state().lastInspectedFleetKey).toEqual({ target: '1.4.276', hostSetKey: 'a\nb' })
    )
    expect(readIds()).toEqual(['a', 'b'])
    expect(getVersion).toHaveBeenCalledOnce()
  })

  it('reads only verified hosts, and only a host that joins an inspected set', async () => {
    const { state, readIds } = setup(['a', 'b', 'unverified'])
    await state().requestFleetInspection('a')
    expect(readIds()).toEqual(['a'])
    expect(state().remoteServerUpdates.has('unverified')).toBe(false)

    await state().requestFleetInspection('a\nb')
    expect(readIds()).toEqual(['a', 'b'])
    await state().requestFleetInspection('b')
    expect(readIds()).toHaveLength(2)
  })

  it('stops after one failed catalog read, crediting nothing and re-queuing nothing', async () => {
    const { state, list } = setup()
    list.mockRejectedValueOnce(new Error('Fixture catalog unavailable'))
    await state().requestFleetInspection('a')
    await new Promise((resolve) => setTimeout(resolve))
    expect(list).toHaveBeenCalledOnce()
    expect(state().lastInspectedFleetKey).toBeNull()
    expect(state().pendingFleetInspection).toBeNull()
    expect(state().activeFleetInspection).toBeNull()

    // The next edge retries it.
    await state().requestFleetInspection('a')
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('re-reads at the first target when it returns while the second is being read', async () => {
    const { state, readIds, hold } = setup()
    await state().requestFleetInspection('a')
    const release = hold()
    state().setUpdateStatus({ state: 'available', version: '1.4.280', changelog: null })
    const second = state().requestFleetInspection('a')
    await vi.waitFor(() => expect(readIds()).toHaveLength(2))
    state().setUpdateStatus({ state: 'not-available' })
    await state().requestFleetInspection('a')
    release()
    await second
    await vi.waitFor(() =>
      expect(state().lastInspectedFleetKey).toEqual({ target: '1.4.276', hostSetKey: 'a' })
    )
    expect(readIds()).toHaveLength(3)
    expect(state().remoteServerUpdates.get('a')?.targetVersion).toBe('1.4.276')
  })

  it('reads a server again that returns while its earlier read is still in flight', async () => {
    const { state, readIds, hold } = setup()
    const release = hold()
    const first = state().requestFleetInspection('a')
    await vi.waitFor(() => expect(readIds()).toHaveLength(1))
    await state().requestFleetInspection('')
    await state().requestFleetInspection('a')
    release()
    await first
    await vi.waitFor(() =>
      expect(state().lastInspectedFleetKey).toEqual({ target: '1.4.276', hostSetKey: 'a' })
    )
    expect(readIds()).toEqual(['a', 'a'])
  })

  it('reads a sole server again after it leaves and returns at the same target', async () => {
    const { state, readIds } = setup()
    await state().requestFleetInspection('a')
    await state().requestFleetInspection('')
    await state().requestFleetInspection('a')
    expect(readIds()).toEqual(['a', 'a'])
  })

  it('lets a re-pair read in flight land while another server is read', async () => {
    const { store, state, hold } = setup(['a', 'b'])
    await state().refreshRemoteServerUpdates()
    store.setState({
      runtimeEnvironments: ['a', 'b'].map((id) => publicRuntimeEnvironment({ id }))
    })
    const release = hold()
    state().forgetRemoteServerUpdates(['a'])
    await vi.waitFor(() => expect(state().remoteServerUpdates.get('a')?.phase).toBe('checking'))
    const reading = state().requestFleetInspection('b')
    release()
    await reading
    await vi.waitFor(() => expect(state().remoteServerUpdates.get('a')?.phase).toBe('available'))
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
