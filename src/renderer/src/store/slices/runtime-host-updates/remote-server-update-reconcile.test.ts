import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { isRemoteServerUpdateActionable } from './remote-server-update-eligibility'

const APP_VERSION = '1.3.0'
const PRERELEASE_VERSION = '1.4.0-rc.1'
const ID = 'env-primary'
const CONTROL_ID = 'env-control'
const MANAGED_ID = 'env-managed'

function server(id: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      { id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://192.0.2.50:6768' }
    ],
    preferredEndpointId: 'ws'
  }
}

type Host = { runtimeId: string; appVersion: string; updater?: boolean | 'disabled' } | Error

function statusFor({
  runtimeId,
  appVersion,
  updater = false
}: Exclude<Host, Error>): RuntimeStatus {
  const { result } = createCompatibleRuntimeStatusResponse(runtimeId)
  if (updater === true) {
    return {
      ...result,
      appVersion,
      capabilities: [...(result.capabilities ?? []), REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: { installMode: 'interactive', automatic: true, reason: 'available' }
    }
  }
  if (updater === 'disabled') {
    return {
      ...result,
      appVersion,
      capabilities: [...(result.capabilities ?? []), REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: {
        installMode: 'interactive',
        automatic: false,
        reason: 'updater-unavailable'
      }
    }
  }
  return { ...result, appVersion }
}

type Held = { selector: string; release: () => void; released: boolean }
const statusReads: Held[] = []
const updaterCalls: { selector: string; method: string; params?: unknown }[] = []
let listed: PublicKnownRuntimeEnvironment[] = []
let hostById = new Map<string, Host>()
let listResponder: () => Promise<PublicKnownRuntimeEnvironment[]> = async () => listed
let updaterResponder: (call: {
  selector: string
  method: string
  params?: unknown
}) => unknown = () => null

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve()
  }
}

async function releaseStatusReads(): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    const pending = statusReads.filter((read) => !read.released)
    if (pending.length === 0) {
      return
    }
    for (const read of pending) {
      read.released = true
      read.release()
    }
    await flush()
  }
}

beforeEach(() => {
  statusReads.length = 0
  updaterCalls.length = 0
  listed = [server(ID), server(CONTROL_ID)]
  hostById = new Map<string, Host>([
    [ID, { runtimeId: 'primary-old', appVersion: '1.2.0', updater: true }],
    [CONTROL_ID, { runtimeId: 'control-old', appVersion: APP_VERSION, updater: true }],
    [MANAGED_ID, { runtimeId: 'managed-old', appVersion: '1.2.0', updater: false }]
  ])
  listResponder = async () => listed
  updaterResponder = () => null
  vi.stubGlobal('window', {
    setTimeout: (callback: () => void) => setTimeout(callback, 0),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    api: {
      runtimeEnvironments: {
        list: () => listResponder(),
        getStatus: ({ selector }: { selector: string }) =>
          new Promise((resolve, reject) => {
            const held: Held = {
              selector,
              released: false,
              release: () => {
                const host = hostById.get(selector) ?? {
                  runtimeId: `${selector}-runtime`,
                  appVersion: APP_VERSION,
                  updater: true
                }
                if (host instanceof Error) {
                  reject(host)
                  return
                }
                resolve({ id: 'status', ok: true, result: statusFor(host) })
              }
            }
            statusReads.push(held)
          }),
        call: async (call: { selector: string; method: string; params?: unknown }) => {
          updaterCalls.push(call)
          const result = updaterResponder(call)
          return result === null
            ? {
                id: 'updater',
                ok: false,
                error: { code: 'remote_update_failed', message: 'Download failed' }
              }
            : { id: 'updater', ok: true, result }
        }
      },
      updater: { getVersion: async () => APP_VERSION }
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function runRefresh(
  store: ReturnType<typeof createTestStore>,
  ...args: Parameters<
    ReturnType<ReturnType<typeof createTestStore>['getState']>['refreshRemoteServerUpdates']
  >
): Promise<void> {
  const promise = store.getState().refreshRemoteServerUpdates(...args)
  await flush()
  await releaseStatusReads()
  await promise
}

describe('R-01: explicit feed results and refresh purposes stay intact', () => {
  it('preserves an explicit prerelease feed result across incidental plain refreshes', async () => {
    listed = [server(ID)]
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: true })
    updaterResponder = () => ({ status: { state: 'available', version: PRERELEASE_VERSION } })
    const store = createTestStore()

    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION
    })
    expect(updaterCalls).toHaveLength(1)

    // An incidental passive refresh compares desktop vs host versions and must neither call the
    // updater nor overwrite the active explicit prerelease feed result on the same host build.
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    expect(updaterCalls).toHaveLength(1)
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION
    })

    // An explicit check on the stable channel supersedes the prerelease result.
    updaterResponder = () => ({ status: { state: 'not-available', version: APP_VERSION } })
    await runRefresh(store, { includePrerelease: false, includePerfPrerelease: false })
    expect(updaterCalls).toHaveLength(2)
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION
    })
  })

  it('preserves an explicit prerelease result across a transient offline read and drops it when automatic updates are disabled', async () => {
    listed = [server(ID)]
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: true })
    updaterResponder = () => ({ status: { state: 'available', version: PRERELEASE_VERSION } })
    const store = createTestStore()

    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })

    // Transient offline observation displays offline without losing the retained explicit result.
    hostById.set(ID, new Error('temporary disconnect'))
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('offline')
    expect(
      isRemoteServerUpdateActionable(store.getState().remoteServerUpdates.get(ID), undefined)
    ).toBe(false)

    // Returning on the same runtime, build, and automatic updater support restores the offer.
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: true })
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION
    })

    // Disabling automatic updates at desktop version must withdraw the retained offer instead of
    // keeping phase=available with support.automatic=false.
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: 'disabled' })
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    const disabledEntry = store.getState().remoteServerUpdates.get(ID)
    expect(disabledEntry).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      support: { automatic: false }
    })
    expect(isRemoteServerUpdateActionable(disabledEntry, undefined)).toBe(false)
  })

  it('defers skipped explicit hosts when a batch starts during list() and settles after they run', async () => {
    listed = [server(ID), server(CONTROL_ID)]
    const store = createTestStore()
    await runRefresh(store)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')

    let releaseList!: () => void
    let listCalls = 0
    listResponder = async () => {
      listCalls += 1
      if (listCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseList = resolve
        })
      }
      return listed
    }

    let releaseBatch!: () => void
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    let downloaded = false
    updaterResponder = (call) => {
      if (call.method === 'updater.check') {
        const host = hostById.get(call.selector)
        const version =
          call.selector === ID && !(host instanceof Error) && host?.appVersion !== APP_VERSION
            ? APP_VERSION
            : PRERELEASE_VERSION
        return { status: { state: 'available', version } }
      }
      if (call.method === 'updater.download') {
        downloaded = true
        return { status: { state: 'downloaded', version: APP_VERSION } }
      }
      if (call.method === 'updater.install') {
        hostById.set(ID, { runtimeId: 'primary-new', appVersion: APP_VERSION, updater: true })
        return { runtimeId: 'primary-old', targetVersion: APP_VERSION }
      }
      return downloaded
        ? { status: { state: 'downloaded', version: APP_VERSION } }
        : { status: { state: 'available', version: APP_VERSION } }
    }
    const baseCall = window.api.runtimeEnvironments.call
    window.api.runtimeEnvironments.call = async (call: {
      selector: string
      method: string
      params?: unknown
    }) => {
      if (call.selector === ID && call.method === 'updater.download') {
        await batchGate
      }
      return baseCall(call)
    }

    // Start explicit prerelease check, then start an update batch for ID before list() returns.
    let explicitSettled = false
    const explicit = store
      .getState()
      .refreshRemoteServerUpdates({ includePrerelease: true, includePerfPrerelease: false })
      .then(() => {
        explicitSettled = true
      })
    await flush()

    const batch = store.getState().startRemoteServerUpdates([ID])
    await flush()
    expect(store.getState().remoteServerUpdatesRunning).toBe(true)

    // Unblock list(): CONTROL_ID is inspected immediately; ID is deferred until after the batch.
    statusReads.length = 0
    updaterCalls.length = 0
    releaseList()
    await flush()
    expect(statusReads.map((read) => read.selector)).toEqual([CONTROL_ID])
    await releaseStatusReads()
    await flush()

    expect(store.getState().remoteServerUpdates.get(CONTROL_ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })
    expect(explicitSettled).toBe(false)

    // Finish the batch; release its replacement status probe so batch finishes, then verify deferred pass.
    releaseBatch()
    await flush()
    const replacement = statusReads.find((read) => !read.released && read.selector === ID)
    expect(replacement).toBeDefined()
    replacement!.released = true
    replacement!.release()
    await batch
    await flush()

    const deferredReads = statusReads.filter((read) => !read.released)
    expect(deferredReads.map((read) => read.selector)).toEqual([ID])
    await releaseStatusReads()
    await explicit

    expect(explicitSettled).toBe(true)
    expect(
      updaterCalls.filter((call) => call.selector === ID && call.method === 'updater.check')
    ).toEqual([
      {
        selector: ID,
        method: 'updater.check',
        params: { includePrerelease: true, includePerfPrerelease: false },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: 1
      }
    ])
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION,
      runtimeId: 'primary-new'
    })
  })

  it('keeps mixed queued refreshes separated so plain refreshes never inherit explicit options', async () => {
    listed = [server(ID), server(MANAGED_ID)]
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: true })
    updaterResponder = () => ({ status: { state: 'available', version: PRERELEASE_VERSION } })
    const store = createTestStore()

    // Start a held first plain pass.
    const first = store.getState().refreshRemoteServerUpdates()
    await flush()
    const firstPassReads = statusReads.filter((read) => !read.released)
    expect(firstPassReads).toHaveLength(2)

    // Queue an explicit prerelease check AND a plain managed-row refresh while pass 1 is in flight.
    hostById.set(MANAGED_ID, { runtimeId: 'managed-new', appVersion: APP_VERSION, updater: false })
    const explicit = store
      .getState()
      .refreshRemoteServerUpdates({ includePrerelease: true, includePerfPrerelease: false })
    const plainManaged = store.getState().refreshRemoteServerUpdates(undefined, {
      environmentIds: [MANAGED_ID],
      preserveFailureDetails: true
    })

    for (const read of firstPassReads) {
      read.released = true
      read.release()
    }
    await flush()
    await releaseStatusReads()
    await Promise.all([first, explicit, plainManaged])

    // Explicit check ran updater.check once for ID; the plain managed pass issued zero updater calls
    // and never touched ID's prerelease result.
    expect(updaterCalls).toHaveLength(1)
    expect(updaterCalls[0]).toMatchObject({
      selector: ID,
      method: 'updater.check',
      params: { includePrerelease: true, includePerfPrerelease: false }
    })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })
    expect(store.getState().remoteServerUpdates.get(MANAGED_ID)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'managed-new'
    })
  })
})

describe('R-02: failed and completed operation outcomes survive routine status refreshes', () => {
  it('keeps Failed, diagnostic error, and Retry while updating observed version, with a second-server control', async () => {
    updaterResponder = (call) =>
      call.selector === CONTROL_ID
        ? { status: { state: 'available', version: PRERELEASE_VERSION } }
        : { status: { state: 'available', version: APP_VERSION } }
    const store = createTestStore()

    // Seed CONTROL_ID with an explicit prerelease feed result and ID with an available update.
    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    expect(store.getState().remoteServerUpdates.get(CONTROL_ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })

    // Run update on ID and fail during download.
    updaterResponder = () => null
    await store.getState().startRemoteServerUpdates([ID])
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'failed',
      error: 'Download failed'
    })

    // Host answers a later passive status refresh with a newer observed version; Failed + error +
    // Retry remain intact while currentVersion updates, and CONTROL_ID keeps its prerelease result.
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: '1.2.5', updater: true })
    updaterCalls.length = 0
    await runRefresh(store, undefined, { preserveFailureDetails: true })

    const failedEntry = store.getState().remoteServerUpdates.get(ID)!
    expect(failedEntry).toMatchObject({
      phase: 'failed',
      error: 'Download failed',
      currentVersion: '1.2.5'
    })
    expect(isRemoteServerUpdateActionable(failedEntry, undefined)).toBe(true)
    expect(store.getState().remoteServerUpdates.get(CONTROL_ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })
    expect(updaterCalls).toHaveLength(0)

    // When status is unavailable or in backoff, keep the failed result and last observed version.
    hostById.set(ID, new Error('status backoff'))
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    const afterOffline = store.getState().remoteServerUpdates.get(ID)!
    expect(afterOffline).toMatchObject({
      phase: 'failed',
      error: 'Download failed',
      currentVersion: '1.2.5'
    })
    expect(isRemoteServerUpdateActionable(afterOffline, undefined)).toBe(true)
  })

  it('scopes a managed-row post-settle refresh to that server without probing unrelated servers', async () => {
    listed = [server(ID), server(MANAGED_ID)]
    updaterResponder = () => ({ status: { state: 'available', version: PRERELEASE_VERSION } })
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: true })
    const store = createTestStore()

    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    statusReads.length = 0
    updaterCalls.length = 0

    hostById.set(MANAGED_ID, { runtimeId: 'managed-new', appVersion: APP_VERSION, updater: false })
    await runRefresh(store, undefined, {
      environmentIds: [MANAGED_ID],
      preserveFailureDetails: true
    })

    expect(statusReads.map((read) => read.selector)).toEqual([MANAGED_ID])
    expect(updaterCalls).toHaveLength(0)
    expect(store.getState().remoteServerUpdates.get(MANAGED_ID)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'managed-new'
    })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })
  })

  it('binds Start to the servers its check observed, never an unchecked one', async () => {
    hostById.set(CONTROL_ID, { runtimeId: 'control-old', appVersion: '1.2.0', updater: true })
    const store = createTestStore()
    await runRefresh(store)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')

    const scoped = store.getState().refreshRemoteServerUpdates(undefined, {
      environmentIds: [CONTROL_ID]
    })
    await flush()
    await releaseStatusReads()
    const check = await scoped
    expect(check).toMatchObject({ fullInventory: false, checkedEnvironmentIds: [CONTROL_ID] })
    updaterCalls.length = 0

    await store.getState().startRemoteServerUpdates(undefined, check)

    expect(new Set(updaterCalls.map((call) => call.selector))).toEqual(new Set([CONTROL_ID]))
    expect(store.getState().remoteServerUpdates.get(CONTROL_ID)?.phase).toBe('failed')
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')
  })

  it('preserves Updated across routine refreshes until a rollback or explicit check supersedes it', async () => {
    listed = [server(ID)]
    const store = createTestStore()
    await runRefresh(store)

    let downloaded = false
    updaterResponder = (call) => {
      if (call.method === 'updater.download') {
        downloaded = true
        return { status: { state: 'downloaded', version: APP_VERSION } }
      }
      if (call.method === 'updater.install') {
        hostById.set(ID, { runtimeId: 'primary-new', appVersion: APP_VERSION, updater: true })
        return { runtimeId: 'primary-old', targetVersion: APP_VERSION }
      }
      return downloaded
        ? { status: { state: 'downloaded', version: APP_VERSION } }
        : { status: { state: 'available', version: APP_VERSION } }
    }
    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()
    await releaseStatusReads()
    await update
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'updated',
      currentVersion: APP_VERSION,
      runtimeId: 'primary-new'
    })

    // Routine reachable and offline refreshes preserve Updated on the same completed build.
    await runRefresh(store)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('updated')
    hostById.set(ID, new Error('temporary disconnect'))
    await runRefresh(store)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('updated')

    // Explicit Check for updates supersedes Updated.
    hostById.set(ID, { runtimeId: 'primary-new', appVersion: APP_VERSION, updater: true })
    updaterResponder = () => ({ status: { state: 'not-available', version: APP_VERSION } })
    await runRefresh(store, { includePrerelease: false, includePerfPrerelease: false })
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('current')

    // After updating to a prerelease build, rolling back to the desktop version clears Updated.
    updaterResponder = (call) => {
      if (call.method === 'updater.check') {
        return { status: { state: 'available', version: PRERELEASE_VERSION } }
      }
      if (call.method === 'updater.download') {
        downloaded = true
        return { status: { state: 'downloaded', version: PRERELEASE_VERSION } }
      }
      if (call.method === 'updater.install') {
        hostById.set(ID, {
          runtimeId: 'primary-rc',
          appVersion: PRERELEASE_VERSION,
          updater: true
        })
        return { runtimeId: 'primary-new', targetVersion: PRERELEASE_VERSION }
      }
      return downloaded
        ? { status: { state: 'downloaded', version: PRERELEASE_VERSION } }
        : { status: { state: 'available', version: PRERELEASE_VERSION } }
    }
    downloaded = false
    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    const rcUpdate = store.getState().startRemoteServerUpdates([ID])
    await flush()
    await releaseStatusReads()
    await rcUpdate
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'updated',
      currentVersion: PRERELEASE_VERSION
    })
    hostById.set(ID, { runtimeId: 'primary-rollback', appVersion: APP_VERSION, updater: true })
    await runRefresh(store)
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'primary-rollback'
    })
  })

  it('withdraws Retry when automatic updates are disabled, clears failures once target is reached, and keeps unmet explicit failures', async () => {
    listed = [server(ID)]
    const store = createTestStore()

    // 1) Fail a stable update 1.2.0 -> 1.3.0, then disable automatic updates on the same build.
    await runRefresh(store)
    updaterResponder = () => null
    await store.getState().startRemoteServerUpdates([ID])
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('failed')

    hostById.set(ID, { runtimeId: 'primary-old', appVersion: '1.2.0', updater: 'disabled' })
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    const disabled = store.getState().remoteServerUpdates.get(ID)!
    expect(disabled).toMatchObject({ phase: 'manual', support: { automatic: false } })
    expect(isRemoteServerUpdateActionable(disabled, undefined)).toBe(false)

    // 2) Fail a stable update 1.2.0 -> 1.3.0, then observe the host already on 1.3.0.
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: '1.2.0', updater: true })
    await runRefresh(store)
    await store.getState().startRemoteServerUpdates([ID])
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('failed')

    hostById.set(ID, { runtimeId: 'primary-new', appVersion: APP_VERSION, updater: true })
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    const reached = store.getState().remoteServerUpdates.get(ID)!
    expect(reached).toMatchObject({ phase: 'current', currentVersion: APP_VERSION })
    expect(isRemoteServerUpdateActionable(reached, undefined)).toBe(false)

    // 3) Fail an explicit prerelease update 1.3.0 -> 1.4.0-rc.1: keep failure while still on 1.3.0
    // (even though 1.3.0 is current vs desktop), then clear once 1.4.0-rc.1 is observed.
    updaterResponder = (call) =>
      call.method === 'updater.check'
        ? { status: { state: 'available', version: PRERELEASE_VERSION } }
        : null
    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    await store.getState().startRemoteServerUpdates([ID])
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'failed',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION,
      error: 'Download failed'
    })

    await runRefresh(store, undefined, { preserveFailureDetails: true })
    const unmetExplicit = store.getState().remoteServerUpdates.get(ID)!
    expect(unmetExplicit).toMatchObject({
      phase: 'failed',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION,
      error: 'Download failed'
    })
    expect(isRemoteServerUpdateActionable(unmetExplicit, undefined)).toBe(true)

    // A default-track offer of another build (the host fell behind this app) does not replace the
    // unmet explicit target or its error.
    hostById.set(ID, { runtimeId: 'primary-older', appVersion: '1.2.0', updater: true })
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'failed',
      currentVersion: '1.2.0',
      targetVersion: PRERELEASE_VERSION,
      error: 'Download failed'
    })

    hostById.set(ID, { runtimeId: 'primary-rc', appVersion: PRERELEASE_VERSION, updater: true })
    await runRefresh(store, undefined, { preserveFailureDetails: true })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'current',
      currentVersion: PRERELEASE_VERSION
    })
  })

  // The update dialog's open refreshes neither carry options nor preserve failure details; they
  // must not erase an explicit attempt's diagnostic while its target is still unmet.
  it('keeps an unmet explicit failure across idle dialog-open refreshes until its target is reached', async () => {
    listed = [server(ID)]
    hostById.set(ID, { runtimeId: 'primary-old', appVersion: APP_VERSION, updater: true })
    const store = createTestStore()
    updaterResponder = (call) =>
      call.method === 'updater.check'
        ? { status: { state: 'available', version: PRERELEASE_VERSION } }
        : null
    await runRefresh(store, { includePrerelease: true, includePerfPrerelease: false })
    await store.getState().startRemoteServerUpdates([ID])
    const failed = {
      phase: 'failed',
      currentVersion: APP_VERSION,
      targetVersion: PRERELEASE_VERSION,
      error: 'Download failed'
    }
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject(failed)

    // Exactly what an idle dialog open runs: a passive full join, then its own full pass. The
    // offer moves to the default track; the error and the attempt's own target stay.
    const diagnostic = {
      phase: 'failed',
      currentVersion: APP_VERSION,
      failedTargetVersion: PRERELEASE_VERSION,
      error: 'Download failed'
    }
    await runRefresh(store, undefined, { joinInFlight: 'full' })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject(diagnostic)
    await runRefresh(store)
    const kept = store.getState().remoteServerUpdates.get(ID)!
    expect(kept).toMatchObject(diagnostic)
    expect(kept.checkOptions).toBeUndefined()
    // The host is current on the default track: nothing newer to install, so no Retry.
    expect(isRemoteServerUpdateActionable(kept, undefined)).toBe(false)

    // Once the observed build reaches the failed target, the same routine open clears it.
    hostById.set(ID, { runtimeId: 'primary-rc', appVersion: PRERELEASE_VERSION, updater: true })
    await runRefresh(store, undefined, { joinInFlight: 'full' })
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'current',
      currentVersion: PRERELEASE_VERSION,
      error: null
    })
    expect(store.getState().remoteServerUpdates.get(ID)?.failedTargetVersion).toBeUndefined()
  })

  it('does not strand checking placeholders when updater.getVersion rejects', async () => {
    listed = [server(ID)]
    const store = createTestStore()
    window.api.updater.getVersion = async () => {
      throw new Error('version lookup failed')
    }
    await expect(store.getState().refreshRemoteServerUpdates()).rejects.toThrow(
      'version lookup failed'
    )
    expect(store.getState().remoteServerUpdates.has(ID)).toBe(false)
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
  })
})

describe('R-03: queued passes settle with independent completion contracts', () => {
  it('resolves a successful first pass even when a queued follow-up pass fails', async () => {
    listed = [server(ID)]
    const store = createTestStore()
    let listCalls = 0
    listResponder = async () => {
      listCalls += 1
      if (listCalls === 2) {
        throw new Error('catalog failed on pass 2')
      }
      return listed
    }

    const first = store.getState().refreshRemoteServerUpdates()
    await flush()
    const second = store.getState().refreshRemoteServerUpdates()

    await releaseStatusReads()
    await expect(first).resolves.toEqual({
      revision: 1,
      options: undefined,
      fullInventory: true,
      checkedEnvironmentIds: [ID],
      checkedPairingsByEnvironmentId: { [ID]: 1 }
    })
    await expect(second).rejects.toThrow('catalog failed on pass 2')
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
  })

  it('rejects a failing first pass without hiding the failure when a queued follow-up succeeds', async () => {
    listed = [server(ID)]
    const store = createTestStore()
    let releaseFirstList!: () => void
    let listCalls = 0
    listResponder = async () => {
      listCalls += 1
      if (listCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstList = resolve
        })
        throw new Error('catalog failed on pass 1')
      }
      return listed
    }

    const first = store.getState().refreshRemoteServerUpdates()
    const second = store.getState().refreshRemoteServerUpdates()
    await flush()
    releaseFirstList()
    await flush()
    await releaseStatusReads()

    await expect(first).rejects.toThrow('catalog failed on pass 1')
    await expect(second).resolves.toEqual({
      revision: 2,
      options: undefined,
      fullInventory: true,
      checkedEnvironmentIds: [ID],
      checkedPairingsByEnvironmentId: { [ID]: 1 }
    })
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
  })
})
