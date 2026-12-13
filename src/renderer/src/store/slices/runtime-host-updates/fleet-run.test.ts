import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY,
  type RemoteServerUpdateSupport
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type {
  QuitAndInstallAdmission,
  UpdateStatus
} from '../../../../../shared/updater/update-status-types'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT
} from '../../../../../shared/updater/updater-renderer-events'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'

const V = '1.4.280'
const V2 = '1.4.281'
const SUPPORT: RemoteServerUpdateSupport = {
  automatic: true,
  installMode: 'interactive',
  reason: 'available'
}
const CAPABILITIES = [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY]

type FakeHost = {
  runtimeId: string
  appVersion: string
  updater: UpdateStatus
  pairingRevision: number
  chats: number
}

const tagOf = (params: unknown): string | null =>
  typeof params === 'object' &&
  params !== null &&
  'targetTag' in params &&
  typeof params.targetTag === 'string'
    ? params.targetTag.slice(1)
    : null

/** A store wired to an in-memory fleet: each server's updater, runtime and pairing, plus this app's updater. */
function setup(ids: string[] = ['a', 'b']) {
  const store = createTestStore()
  const state = store.getState
  const hosts = new Map(
    ids.map((id): [string, FakeHost] => [
      id,
      {
        runtimeId: `${id}-1`,
        appVersion: '1.4.270',
        updater: { state: 'idle' },
        pairingRevision: 1,
        chats: 1
      }
    ])
  )
  const host = (id: string): FakeHost => {
    const found = hosts.get(id)
    if (!found) {
      throw new Error(`Unknown fixture host ${id}`)
    }
    return found
  }
  const gates = new Map<string, Promise<void>>()
  const failures = new Map<string, string>()
  const installs: string[] = []
  const response = createCompatibleRuntimeStatusResponse()
  const runtimeStatus = (id: string) => ({
    ...response.result,
    runtimeId: host(id).runtimeId,
    appVersion: host(id).appVersion,
    capabilities: CAPABILITIES
  })
  const snapshot = (id: string) => ({
    appVersion: host(id).appVersion,
    runtimeId: host(id).runtimeId,
    support: SUPPORT,
    status: host(id).updater,
    pinnedVersionSupported: true
  })
  const call = vi.fn(
    async ({
      selector,
      method,
      params
    }: {
      selector: string
      method: string
      params?: unknown
      timeoutMs?: number
    }) => {
      await gates.get(`${selector} ${method}`)
      const failure = failures.get(`${selector} ${method}`)
      if (failure) {
        throw new Error(failure)
      }
      const fake = host(selector)
      if (method === 'updater.check') {
        const version = tagOf(params) ?? V
        fake.updater = { state: 'available', version, changelog: null }
        return { ok: true, result: { ...snapshot(selector), pinnedVersion: version } }
      }
      if (method === 'updater.download') {
        const version = fake.updater.state === 'available' ? fake.updater.version : V
        fake.updater = { state: 'downloaded', version }
      }
      if (method === 'updater.install') {
        installs.push(selector)
        const result = {
          accepted: true,
          fromVersion: fake.appVersion,
          targetVersion: V,
          runtimeId: fake.runtimeId
        }
        // The server restarts onto the update right after it accepts.
        Object.assign(fake, {
          runtimeId: `${selector}-2`,
          appVersion: V,
          updater: { state: 'idle' }
        })
        return { ok: true, result }
      }
      if (method === 'updater.restartImpact') {
        const chats = Array.from({ length: fake.chats }, (_, index) => ({ id: String(index) }))
        return { ok: true, result: { chats, terminalPtyIds: [] } }
      }
      return { ok: true, result: snapshot(selector) }
    }
  )
  let listGate: Promise<void> = Promise.resolve()
  const environments = () =>
    ids.map((id) => publicRuntimeEnvironment({ id, pairingRevision: host(id).pairingRevision }))
  const list = vi.fn(async () => {
    await listGate
    return environments()
  })
  const getStatus = vi.fn(async ({ selector }: { selector: string }) => ({
    ...response,
    result: { ...runtimeStatus(selector), remoteUpdateSupport: SUPPORT }
  }))
  const hostStatus = (id: string): RuntimeEnvironmentStatus => {
    const status = runtimeStatus(id)
    return {
      status,
      appVersion: status.appVersion,
      checkedAt: 1,
      snapshot: {
        environmentId: id,
        pairingRevision: host(id).pairingRevision,
        sequence: 1,
        checkedAt: 1,
        status,
        transport: 'ready',
        verification: 'verified'
      }
    }
  }
  /** Publishes the fleet's current pairings and runtimes to the store, as the host owner would. */
  const sync = () =>
    store.setState({
      runtimeEnvironments: environments(),
      runtimeStatusByEnvironmentId: new Map(ids.map((id) => [id, hostStatus(id)]))
    })
  const updater = {
    getVersion: vi.fn(async () => '1.4.276'),
    download: vi.fn(async () => {}),
    getStatus: vi.fn(async (): Promise<UpdateStatus> => ({
      state: 'downloading',
      percent: 0,
      version: state().fleetRun?.target ?? V
    })),
    getInstallReadiness: vi.fn(async () => ({ ok: true })),
    quitAndInstall: vi.fn(async (): Promise<QuitAndInstallAdmission> => ({ accepted: true }))
  }
  const events = new EventTarget()
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { list, getStatus, call }, updater },
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    addEventListener: (name: string, listener: () => void) =>
      events.addEventListener(name, listener),
    removeEventListener: (name: string, listener: () => void) =>
      events.removeEventListener(name, listener),
    dispatchEvent: (event: Event) => events.dispatchEvent(event)
  })
  const row = (id: string): RemoteServerUpdateEntry => ({
    environmentId: id,
    name: id,
    phase: 'available',
    currentVersion: '1.4.270',
    targetVersion: V,
    progress: null,
    runtimeId: host(id).runtimeId,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: SUPPORT,
    error: null
  })
  store.setState({
    runningAppVersion: '1.4.276',
    remoteServerUpdates: new Map(ids.map((id) => [id, row(id)])),
    setRuntimeEnvironments: (listed) => store.setState({ runtimeEnvironments: listed })
  })
  sync()
  const hold = (key: string) => {
    let release = () => {}
    gates.set(key, new Promise((resolve) => (release = resolve)))
    return () => {
      gates.delete(key)
      release()
    }
  }
  const holdList = () => {
    let release = () => {}
    listGate = new Promise((resolve) => (release = resolve))
    return release
  }
  const offer = (version = V, fields: Partial<{ automaticDownload: boolean }> = {}) =>
    state().setUpdateStatus({ state: 'available', version, changelog: null, ...fields })
  const stageAll = async () => {
    offer()
    await state().startFleetUpdate()
    state().setUpdateStatus({ state: 'downloaded', version: V })
  }
  const rowOf = (id: string) => state().remoteServerUpdates.get(id)
  const phases: string[] = []
  store.subscribe((next, previous) => {
    if (next.remoteServerUpdatesRunPhase !== previous.remoteServerUpdatesRunPhase) {
      phases.push(next.remoteServerUpdatesRunPhase)
    }
  })
  const callsTo = (method: string) =>
    call.mock.calls.filter(([args]) => args.method === method).map(([args]) => args.selector)
  return {
    store,
    state,
    host,
    sync,
    hold,
    holdList,
    failures,
    installs,
    updater,
    getStatus,
    call,
    callsTo,
    offer,
    stageAll,
    rowOf,
    phases
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('fleet run: staging and row identity', () => {
  it('stages every server at the exact target alongside the desktop, and staged is not running', async () => {
    const { state, offer, updater, rowOf, callsTo, call } = setup()
    offer()
    const started = state().startFleetUpdate()
    expect(state().remoteServerUpdatesRunPhase).toBe('staging')
    expect(state().remoteServerUpdatesRunning).toBe(true)
    await started

    expect(updater.download).toHaveBeenCalledOnce()
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
    expect(state().remoteServerUpdatesRunning).toBe(false)
    expect(rowOf('a')).toMatchObject({
      phase: 'downloaded',
      stage: { target: V, pairingRevision: 1, runtimeId: 'a-1' }
    })
    expect(callsTo('updater.check')).toEqual(['a', 'b'])
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ targetTag: `v${V}` }) })
    )
  })

  it('keeps a staged row by reference across a refresh, and only another client moving it on retires it', async () => {
    const { state, stageAll, rowOf, getStatus, host, sync } = setup()
    await stageAll()
    const staged = rowOf('a')
    getStatus.mockClear()
    await state().refreshRemoteServerUpdates()
    expect(rowOf('a')).toBe(staged)
    expect(getStatus).not.toHaveBeenCalled()

    host('b').appVersion = V
    sync()
    await state().refreshRemoteServerUpdates()
    expect(rowOf('a')).toBe(staged)
    expect(rowOf('b')?.phase).toBe('current')
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
  })

  it('Update all during an in-flight refresh is queued and then runs without lost writes', async () => {
    const { state, offer, holdList, rowOf } = setup()
    offer()
    const releaseList = holdList()
    const refreshing = state().refreshRemoteServerUpdates()
    expect(state().remoteServerUpdatesChecking).toBe(true)

    await state().startFleetUpdate()
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(state().queuedFleetAction).not.toBeNull()

    releaseList()
    await refreshing
    await vi.waitFor(() => expect(state().remoteServerUpdatesRunPhase).toBe('staged'))
    expect(state().queuedFleetAction).toBeNull()
    expect(rowOf('a')).toMatchObject({ phase: 'downloaded', stage: { target: V } })
    expect(rowOf('b')).toMatchObject({ phase: 'downloaded', stage: { target: V } })
  })

  it('Single V2 edge during T11 refresh replays T2 on refresh settle', async () => {
    const { state, stageAll, holdList, offer, rowOf } = setup()
    await stageAll()
    const first = state().fleetRun?.generation ?? 0
    const releaseList = holdList()
    const refreshing = state().refreshRemoteServerUpdates()
    offer(V2)
    // The latch moves at once, but the supersede waits for the refresh it would race.
    expect(state().fleetTargetLatch).toBe(V2)
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
    expect(rowOf('a')?.stage?.target).toBe(V)

    releaseList()
    await refreshing
    await vi.waitFor(() => expect(state().remoteServerUpdatesRunPhase).toBe('staged'))
    expect(state().fleetRun).toMatchObject({ target: V2, generation: first + 1 })
    expect(rowOf('a')).toMatchObject({ phase: 'downloaded', stage: { target: V2 } })
  })

  it('retries only the failed subset and leaves valid staged rows untouched', async () => {
    const { state, stageAll, failures, rowOf, callsTo } = setup()
    failures.set('b updater.check', 'Fixture server offline')
    await stageAll()
    expect(rowOf('b')?.phase).toBe('failed')
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
    const staged = rowOf('a')

    failures.clear()
    await state().startFleetUpdate()
    expect(rowOf('a')).toBe(staged)
    expect(rowOf('b')).toMatchObject({ phase: 'downloaded', stage: { target: V } })
    expect(callsTo('updater.check')).toEqual(['a', 'b', 'b'])
  })

  it('runs a pending joined-host inspection before a queued Update all', async () => {
    const { state, store, offer, holdList, rowOf } = setup(['a', 'b', 'c'])
    const rows = new Map(state().remoteServerUpdates)
    rows.delete('c')
    store.setState({ remoteServerUpdates: rows })
    offer()
    const releaseList = holdList()
    const refreshing = state().refreshRemoteServerUpdates(undefined, ['a'])
    await state().requestFleetInspection('a\nb\nc')
    expect(state().pendingFleetInspection?.hostSetKey).toBe('a\nb\nc')
    await state().startFleetUpdate()
    expect(state().queuedFleetAction).not.toBeNull()

    releaseList()
    await refreshing
    await vi.waitFor(() => expect(state().remoteServerUpdatesRunPhase).toBe('staged'))
    // The click ran only after host c was read, so it staged c as well.
    expect(rowOf('c')).toMatchObject({ phase: 'downloaded', stage: { target: V } })
  })

  it('runs a re-check asked for during staging once the batch settles', async () => {
    const { state, offer, hold, rowOf } = setup()
    offer()
    const releaseB = hold('b updater.download')
    const started = state().startFleetUpdate()
    state().requestRemoteServerUpdatesRecheck()
    expect(state().remoteServerUpdatesRecheckOwed).toBe(true)
    expect(state().remoteServerUpdatesCheckRevision).toBe(0)

    releaseB()
    await started
    const staged = rowOf('a')
    expect(state().remoteServerUpdatesCheckRevision).toBe(1)
    expect(state().remoteServerUpdatesRecheckOwed).toBe(false)
    await vi.waitFor(() => expect(state().remoteServerUpdatesChecking).toBe(false))
    expect(rowOf('a')).toBe(staged)
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
  })

  it('puts back servers a drained batch never started, so none stays queued', async () => {
    const { state, offer, hold, rowOf } = setup(['a', 'b', 'c'])
    const original = rowOf('c')
    offer()
    const releaseA = hold('a updater.download')
    const releaseB = hold('b updater.download')
    const started = state().startFleetUpdate()
    await vi.waitFor(() => expect(rowOf('c')?.phase).toBe('queued'))
    state().setUpdateStatus({ state: 'not-available' })
    releaseA()
    releaseB()
    await started

    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(rowOf('c')).toBe(original)
    expect([...state().remoteServerUpdates.values()].map((row) => row.phase)).not.toContain(
      'queued'
    )
  })

  it('retries a failed server while the desktop is still downloading the target', async () => {
    const { state, offer, failures, rowOf } = setup()
    failures.set('b updater.check', 'Fixture server offline')
    offer()
    await state().startFleetUpdate()
    state().setUpdateStatus({ state: 'downloading', percent: 40, version: V })
    expect(rowOf('b')?.phase).toBe('failed')

    failures.clear()
    await state().startFleetUpdate()
    expect(rowOf('b')).toMatchObject({ phase: 'downloaded', stage: { target: V } })
  })

  it('installs a retained staged row from Settings without downloading it again', async () => {
    const { state, stageAll, callsTo, rowOf } = setup(['a'])
    await stageAll()
    state().endFleetRun()
    expect(state().fleetRun).toBeNull()
    expect(rowOf('a')?.stage?.target).toBe(V)

    await state().startRemoteServerUpdates(['a'])
    expect(callsTo('updater.check')).toEqual(['a'])
    expect(callsTo('updater.install')).toEqual(['a'])
    expect(rowOf('a')?.phase).toBe('updated')
  })

  it('runs a row staged for a replaced target in full from Settings, without its stage', async () => {
    const { state, stageAll, offer, callsTo, rowOf } = setup(['a'])
    await stageAll()
    state().endFleetRun()
    offer(V2)

    await state().startRemoteServerUpdates(['a'])
    expect(callsTo('updater.check')).toEqual(['a', 'a'])
    expect(rowOf('a')).toMatchObject({ phase: 'updated' })
    expect(rowOf('a')?.stage).toBeUndefined()
  })
})

describe('fleet run: re-entry and desktop status', () => {
  it('re-enters a fully staged fleet directly, with no batch', async () => {
    const { state, stageAll, call, rowOf } = setup()
    await stageAll()
    state().endFleetRun()
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(rowOf('a')?.stage?.target).toBe(V)

    call.mockClear()
    await state().startFleetUpdate()
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
    expect(state().fleetRun?.target).toBe(V)
    expect(call).not.toHaveBeenCalled()
  })

  it('drains staging on a desktop download error, keeps valid rows, and retries from the error', async () => {
    const { state, offer, hold, rowOf, updater } = setup()
    offer()
    const releaseB = hold('b updater.download')
    const started = state().startFleetUpdate()
    await vi.waitFor(() => expect(rowOf('a')?.phase).toBe('downloaded'))
    state().setUpdateStatus({
      state: 'error',
      message: 'Fixture download failed',
      failurePhase: 'download',
      retryable: true
    })
    expect(state().remoteServerUpdatesRunPhase).toBe('staging')

    releaseB()
    await started
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(state().fleetRun).toBeNull()
    expect(rowOf('a')?.stage?.target).toBe(V)
    expect(rowOf('b')?.stage?.target).toBe(V)

    updater.download.mockClear()
    await state().startFleetUpdate()
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
    expect(updater.download).toHaveBeenCalledOnce()
  })

  it('never re-enters from an install error', async () => {
    const { state, stageAll } = setup()
    await stageAll()
    state().setUpdateStatus({ state: 'error', message: 'Fixture', retryAction: 'install' })
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    await state().startFleetUpdate()
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
  })

  it('ends on a check-phase error', async () => {
    const { state, stageAll, rowOf } = setup()
    await stageAll()
    state().setUpdateStatus({ state: 'error', message: 'Fixture check failed' })
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(rowOf('a')?.stage?.target).toBe(V)
  })

  it('ends like a desktop error when main refuses the desktop download', async () => {
    const { state, offer, updater } = setup()
    updater.getStatus.mockResolvedValueOnce({ state: 'available', version: V, changelog: null })
    offer()
    await state().startFleetUpdate()
    expect(updater.download).toHaveBeenCalledOnce()
    expect(state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(state().fleetRun).toBeNull()
  })

  it('keeps staged through a background re-check in notify mode and re-dispatches once', async () => {
    const { state, stageAll, offer, updater } = setup()
    await stageAll()
    updater.download.mockClear()
    state().setUpdateStatus({ state: 'checking' })
    offer()
    offer()
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
    await vi.waitFor(() => expect(updater.download).toHaveBeenCalledOnce())
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
  })

  it('hands an automatic download in auto mode back to the desktop, and ends on not-available', async () => {
    const auto = setup()
    auto.store.setState({
      settings: { ...getDefaultSettings('/fixture-home'), automaticUpdateMode: 'auto' }
    })
    await auto.stageAll()
    auto.state().setUpdateStatus({ state: 'checking' })
    auto.offer(V, { automaticDownload: true })
    expect(auto.state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(auto.rowOf('a')?.stage?.target).toBe(V)

    const quiet = setup()
    await quiet.stageAll()
    quiet.state().setUpdateStatus({ state: 'not-available' })
    expect(quiet.state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(quiet.state().fleetRun).toBeNull()
  })

  it('fences a late result for the replaced target while staging, then stages the new one', async () => {
    const { state, offer, hold, rowOf, store } = setup()
    const seen: string[] = []
    offer()
    const releaseA = hold('a updater.download')
    const started = state().startFleetUpdate()
    await vi.waitFor(() => expect(rowOf('b')?.phase).toBe('downloaded'))
    offer(V2)
    store.subscribe((next) => {
      const a = next.remoteServerUpdates.get('a')
      seen.push(`${a?.phase}@${a?.stage?.target}`)
    })
    releaseA()
    await started
    expect(seen).not.toContain(`downloaded@${V}`)
    await vi.waitFor(() => expect(state().remoteServerUpdatesRunPhase).toBe('staged'))
    expect(state().fleetRun?.target).toBe(V2)
    expect(rowOf('a')?.stage?.target).toBe(V2)
    expect(rowOf('b')?.stage?.target).toBe(V2)
  })
})

describe('fleet run: restart all', () => {
  it('re-reads impact once when the cohort changes and installs no server it did not read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { state, stageAll, hold, host, sync, installs, callsTo, updater } = setup()
    await stageAll()
    const releaseImpact = hold('a updater.restartImpact')
    const restarting = state().restartFleet()
    host('b').pairingRevision = 2
    sync()
    releaseImpact()
    await restarting

    expect(callsTo('updater.restartImpact')).toEqual(['a', 'b', 'a'])
    expect(installs).toEqual(['a'])
    expect(updater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('ends a staged run whose servers are all gone, and never restarts an empty cohort', async () => {
    const removed = setup(['a'])
    await removed.stageAll()
    removed.store.setState({ runtimeEnvironments: [] })
    removed.state().forgetRemoteServerUpdates(['a'])
    expect(removed.state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(removed.state().fleetRun).toBeNull()

    const moved = setup(['a'])
    await moved.stageAll()
    moved.host('a').runtimeId = 'a-9'
    moved.sync()
    await moved.state().restartFleet()
    expect(moved.state().remoteServerUpdatesRunPhase).toBe('idle')
    expect(moved.installs).toEqual([])
    expect(moved.updater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('marks a server whose install request timed out unconfirmed, not failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { state, stageAll, failures, rowOf } = setup()
    await stageAll()
    failures.set('b updater.install', 'Runtime request timed out before updater.install completed')
    await state().restartFleet()
    expect(rowOf('a')).toMatchObject({ phase: 'restarting', install: { targetVersion: V } })
    expect(rowOf('b')).toMatchObject({ phase: 'restarting', unconfirmed: true, error: null })
  })

  it('waits for another click when more chats would stop than the card showed', async () => {
    const { state, stageAll, installs } = setup()
    await stageAll()
    await state().restartFleet(1)
    expect(installs).toEqual([])
    expect(state().fleetRun?.impact).toBe(2)
    expect(state().remoteServerUpdatesRunPhase).toBe('staged')
  })

  it('queues Restart all during a check and runs it once the check settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { state, stageAll, holdList, installs } = setup()
    await stageAll()
    const releaseList = holdList()
    const refreshing = state().refreshRemoteServerUpdates()
    await state().restartFleet()
    expect(installs).toEqual([])
    releaseList()
    await refreshing
    await vi.waitFor(() => expect(installs).toEqual(['a', 'b']))
  })

  it('marks a server with no reply by the deadline unconfirmed, and its late reply cannot overwrite that', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { state, stageAll, hold, rowOf, call } = setup()
    await stageAll()
    const key = 'b updater.install'
    const releaseB = hold(key)
    const restarting = state().restartFleet()
    await vi.advanceTimersByTimeAsync(20_000)
    await restarting

    expect(rowOf('a')).toMatchObject({ phase: 'restarting', install: { targetVersion: V } })
    expect(rowOf('b')).toMatchObject({ phase: 'restarting', unconfirmed: true })
    const sent = call.mock.calls.find(([args]) => `${args.selector} ${args.method}` === key)?.[0]
    // The call outlives the shared deadline by a second, less the time already spent.
    expect(sent?.timeoutMs).toBeGreaterThan(1_000)
    expect(sent?.timeoutMs).toBeLessThanOrEqual(21_000)
    releaseB()
    await vi.advanceTimersByTimeAsync(0)
    expect(rowOf('b')).toMatchObject({ phase: 'restarting', unconfirmed: true })
  })

  const triggers: [string, (setupResult: ReturnType<typeof setup>) => Promise<void>][] = [
    [
      'a refused admission',
      async ({ state, updater }) => {
        updater.quitAndInstall.mockResolvedValueOnce({ accepted: false, reason: 'busy' })
        await state().restartFleet()
      }
    ],
    [
      'a rejection after the abort event',
      async ({ state, updater }) => {
        updater.quitAndInstall.mockImplementationOnce(async () => {
          window.dispatchEvent(new Event(ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT))
          throw new Error('Fixture restart preparation failed')
        })
        await state().restartFleet()
      }
    ],
    [
      'a vetoed quit',
      async ({ state }) => {
        await state().restartFleet()
        window.dispatchEvent(new Event(ORCA_APP_RESTART_ABORTED_EVENT))
        window.dispatchEvent(new Event(ORCA_APP_RESTART_ABORTED_EVENT))
      }
    ],
    [
      'an install error',
      async ({ state }) => {
        await state().restartFleet()
        state().setUpdateStatus({ state: 'error', message: 'Fixture', failurePhase: 'install' })
      }
    ],
    [
      'the outcome guard',
      async ({ state }) => {
        await state().restartFleet()
        await vi.advanceTimersByTimeAsync(120_000)
      }
    ]
  ]

  it.each(triggers)(
    'runs the abort fallback exactly once after %s and keeps the desktop status',
    async (_name, trigger) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const fleet = setup()
      await fleet.stageAll()
      const desktop = fleet.state().updateStatus
      await trigger(fleet)
      await vi.waitFor(() => expect(fleet.state().remoteServerUpdatesRunPhase).toBe('idle'))
      await vi.advanceTimersByTimeAsync(120_000)

      expect(fleet.phases.filter((phase) => phase === 'running')).toHaveLength(1)
      expect(fleet.installs).toEqual(['a', 'b'])
      expect(fleet.rowOf('a')?.phase).toBe('updated')
      expect(fleet.state().fleetRun).toBeNull()
      if (fleet.state().updateStatus.state !== 'error') {
        expect(fleet.state().updateStatus).toBe(desktop)
      }
    }
  )

  it('reconciles an unconfirmed server from its status after the fallback', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { state, stageAll, hold, rowOf, updater } = setup()
    await stageAll()
    hold('b updater.install')
    updater.quitAndInstall.mockResolvedValueOnce({ accepted: false, reason: 'busy' })
    const restarting = state().restartFleet()
    await vi.advanceTimersByTimeAsync(20_000)
    await restarting
    await vi.waitFor(() => expect(state().remoteServerUpdatesRunPhase).toBe('idle'))
    // Same runtime and still holding the download: the server never got the restart.
    expect(rowOf('b')).toMatchObject({ phase: 'downloaded', stage: { target: V } })
    expect(rowOf('b')?.unconfirmed).toBeUndefined()
  })
})
