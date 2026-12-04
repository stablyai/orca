// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import { TooltipProvider } from '@/components/ui/tooltip'
import { GeneralRemoteServerUpdates } from '@/components/settings/updates/GeneralRemoteServerUpdates'
import { RuntimeEnvironmentsPane } from '@/components/settings/runtime-environments/catalog/RuntimeEnvironmentsPane'
import { RuntimeServersPageProvider } from '@/components/settings/runtime-environments/runtime-servers-page-context'
import { RemoteServerUpdateDialog } from '@/components/settings/runtime-environments/updates/RemoteServerUpdateDialog'
import { joinAndReconcileRemoteServerUpdates } from '@/runtime/hosts/updates/reconcile-uncovered-remote-server-updates'
import { createTestStore } from '../../testing/app-store-test-fixture'

const APP_VERSION = '1.3.0'
const PRERELEASE_VERSION = '1.4.0-rc.1'
const ID = 'env-updater'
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
      { id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: `ws://192.0.2.50:6768` }
    ],
    preferredEndpointId: 'ws'
  }
}

type Host = { runtimeId: string; appVersion: string; updater?: boolean }

function statusFor({ runtimeId, appVersion, updater = false }: Host): RuntimeStatus {
  const { result } = createCompatibleRuntimeStatusResponse(runtimeId)
  return updater
    ? {
        ...result,
        appVersion,
        capabilities: [...(result.capabilities ?? []), REMOTE_SERVER_UPDATE_CAPABILITY],
        remoteUpdateSupport: { installMode: 'interactive', automatic: true, reason: 'available' }
      }
    : { ...result, appVersion }
}

type Held = { selector: string; release: () => void; released: boolean }

const statusReads: Held[] = []
const updaterCalls: { method: string; params?: unknown }[] = []
let listed: PublicKnownRuntimeEnvironment[] = [server(ID)]
let hostById = new Map<string, Host>()
let updaterGate: { promise: Promise<void>; open: () => void } | null = null
let updaterResponder: (call: { method: string; params?: unknown }) => unknown = () => null

function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => {}
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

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

const originalApi = window.api

beforeEach(() => {
  statusReads.length = 0
  updaterCalls.length = 0
  listed = [server(ID)]
  hostById = new Map([
    [ID, { runtimeId: 'runtime-old', appVersion: APP_VERSION, updater: true }],
    [MANAGED_ID, { runtimeId: 'managed-old', appVersion: '1.2.0', updater: false }]
  ])
  updaterGate = null
  updaterResponder = () => ({ status: { state: 'available', version: PRERELEASE_VERSION } })
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      runtimeEnvironments: {
        list: async () => listed,
        getStatusSnapshots: async () => [],
        getStatus: ({ selector }: { selector: string }) =>
          new Promise((resolve) => {
            const held: Held = {
              selector,
              released: false,
              release: () => {
                const host = hostById.get(selector) ?? {
                  runtimeId: 'runtime-old',
                  appVersion: APP_VERSION,
                  updater: true
                }
                resolve({ id: 'status', ok: true, result: statusFor(host) })
              }
            }
            statusReads.push(held)
          }),
        call: async (call: { method: string; params?: unknown }) => {
          updaterCalls.push(call)
          await updaterGate?.promise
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
      ephemeralVm: { listRuntimes: async () => [] },
      updater: { getVersion: async () => APP_VERSION }
    }
  })
  useAppStore.setState({
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    remoteServerUpdates: new Map(),
    remoteServerUpdateCheckOptions: null,
    remoteServerUpdatesChecking: false,
    remoteServerUpdatesRunning: false,
    remoteServerUpdateDialogOpen: false,
    remoteServerUpdatesLastCheckedAt: null
  })
})

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: originalApi
  })
})

describe('passive dialog open joins an in-flight explicit update check', () => {
  it('keeps General settings Shift-click prerelease check intact without queuing a plain pass', async () => {
    // Seed an entry so GeneralRemoteServerUpdates renders its Check button.
    const initial = useAppStore.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseStatusReads()
    await initial
    expect(useAppStore.getState().remoteServerUpdates.get(ID)?.phase).toBe('current')
    statusReads.length = 0
    updaterCalls.length = 0

    const view = render(
      <TooltipProvider>
        <GeneralRemoteServerUpdates />
      </TooltipProvider>
    )
    const checkButton = view.getByRole('button', { name: 'Check' })
    await act(async () => {
      fireEvent.click(checkButton, { shiftKey: true })
      await flush()
    })

    // First pass is still held at getStatus; expanding inline did not queue a second plain pass.
    expect(statusReads).toHaveLength(1)

    await act(async () => {
      await releaseStatusReads()
    })

    expect(statusReads).toHaveLength(1)
    expect(updaterCalls).toEqual([
      {
        selector: ID,
        method: 'updater.check',
        params: { includePrerelease: true, includePerfPrerelease: false },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: 1
      }
    ])
    expect(useAppStore.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })
    expect(useAppStore.getState().remoteServerUpdateCheckOptions).toEqual({
      includePrerelease: true,
      includePerfPrerelease: false
    })
  })

  it('keeps RuntimeEnvironmentsPane Shift-click prerelease check intact while dialog mounts on a held first pass', async () => {
    const view = render(
      <TooltipProvider>
        <RuntimeServersPageProvider>
          <RuntimeEnvironmentsPane
            settings={createGlobalSettingsFixture()}
            setActiveRuntimeEnvironmentPreference={async () => true}
            canGeneratePairingUrl={false}
          />
          <RemoteServerUpdateDialog />
        </RuntimeServersPageProvider>
      </TooltipProvider>
    )
    await act(async () => {
      await flush()
      await releaseStatusReads()
    })
    expect(useAppStore.getState().remoteServerUpdates.get(ID)?.phase).toBe('current')
    statusReads.length = 0
    updaterCalls.length = 0

    const moreActions = view.getByRole('button', { name: `More actions for ${ID}` })
    await act(async () => {
      fireEvent.pointerDown(moreActions, { button: 0, ctrlKey: false, pointerType: 'mouse' })
      await flush()
    })
    const checkItem = await view.findByRole('menuitem', { name: 'Check for updates' })
    await act(async () => {
      fireEvent.click(checkItem, { shiftKey: true })
      await flush()
    })

    expect(useAppStore.getState().remoteServerUpdateDialogOpen).toBe(true)
    expect(statusReads).toHaveLength(1)

    await act(async () => {
      await releaseStatusReads()
    })

    expect(statusReads).toHaveLength(1)
    expect(updaterCalls).toEqual([
      {
        selector: ID,
        method: 'updater.check',
        params: { includePrerelease: true, includePerfPrerelease: false },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: 1
      }
    ])
    expect(useAppStore.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      targetVersion: PRERELEASE_VERSION
    })
    expect(useAppStore.getState().remoteServerUpdateCheckOptions).toEqual({
      includePrerelease: true,
      includePerfPrerelease: false
    })
  })
})

function configureBatchUpdater(outcome: 'success' | 'failure'): void {
  if (outcome === 'failure') {
    updaterResponder = () => null
    return
  }
  let downloaded = false
  updaterResponder = (call) => {
    if (call.method === 'updater.download') {
      downloaded = true
      return { status: { state: 'downloaded', version: APP_VERSION } }
    }
    if (call.method === 'updater.install') {
      hostById.set(ID, { runtimeId: 'runtime-new', appVersion: APP_VERSION, updater: true })
      return { runtimeId: 'runtime-old', targetVersion: APP_VERSION }
    }
    return downloaded
      ? { status: { state: 'downloaded', version: APP_VERSION } }
      : { status: { state: 'available', version: APP_VERSION } }
  }
}

describe('overlapping update batches preserve and drain pending refreshes', () => {
  it.each(['success', 'failure'] as const)(
    'drains a bounded refresh requested while an update batch is running (%s)',
    async (outcome) => {
      listed = [server(ID), server(MANAGED_ID)]
      hostById.set(ID, { runtimeId: 'runtime-old', appVersion: '1.2.0', updater: true })
      const store = createTestStore()
      const initial = store.getState().refreshRemoteServerUpdates()
      await flush()
      await releaseStatusReads()
      await initial
      expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')
      expect(store.getState().remoteServerUpdates.get(MANAGED_ID)?.phase).toBe('manual')

      configureBatchUpdater(outcome)
      updaterGate = gate()
      const batch = store.getState().startRemoteServerUpdates([ID])
      await flush()
      expect(store.getState().remoteServerUpdatesRunning).toBe(true)

      // Managed server finishes updating during the batch; repeated settle calls coalesce to one pass.
      hostById.set(MANAGED_ID, {
        runtimeId: 'managed-new',
        appVersion: APP_VERSION,
        updater: false
      })
      const readsBeforeRequests = statusReads.length
      const during1 = store
        .getState()
        .refreshRemoteServerUpdates(undefined, { preserveFailureDetails: true })
      const during2 = store
        .getState()
        .refreshRemoteServerUpdates(undefined, { preserveFailureDetails: true })
      await flush()
      expect(statusReads).toHaveLength(readsBeforeRequests)

      // Finish the batch (for success, release its replacement runtime status probe too).
      updaterGate.open()
      await flush()
      if (outcome === 'success') {
        const replacement = statusReads.find((read) => !read.released && read.selector === ID)
        expect(replacement).toBeDefined()
        replacement!.released = true
        replacement!.release()
      }
      await batch
      await flush()

      // Exactly one bounded post-batch refresh pass starts for both servers.
      const pendingReads = statusReads.filter((read) => !read.released)
      expect(pendingReads.map((read) => read.selector).sort()).toEqual([MANAGED_ID, ID])
      await releaseStatusReads()
      await Promise.all([during1, during2])

      expect(store.getState().remoteServerUpdates.get(MANAGED_ID)).toMatchObject({
        phase: 'current',
        currentVersion: APP_VERSION,
        runtimeId: 'managed-new'
      })
      expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject(
        outcome === 'success'
          ? { phase: 'updated', currentVersion: APP_VERSION, runtimeId: 'runtime-new' }
          : { phase: 'failed', error: 'Download failed' }
      )
      expect(store.getState().remoteServerUpdatesChecking).toBe(false)
    }
  )

  it.each(['success', 'failure'] as const)(
    'preserves and drains a refresh queued before an update batch starts (%s)',
    async (outcome) => {
      listed = [server(ID), server(MANAGED_ID)]
      hostById.set(ID, { runtimeId: 'runtime-old', appVersion: '1.2.0', updater: true })
      const store = createTestStore()
      const initial = store.getState().refreshRemoteServerUpdates()
      await flush()
      await releaseStatusReads()
      await initial

      // Start an in-flight refresh and queue a second pass before the batch begins.
      const first = store.getState().refreshRemoteServerUpdates()
      await flush()
      const firstPassReads = statusReads.filter((read) => !read.released)
      expect(firstPassReads).toHaveLength(2)

      hostById.set(MANAGED_ID, {
        runtimeId: 'managed-new',
        appVersion: APP_VERSION,
        updater: false
      })
      const queued = store
        .getState()
        .refreshRemoteServerUpdates(undefined, { preserveFailureDetails: true })

      // Start the update batch while first refresh is still in flight.
      configureBatchUpdater(outcome)
      updaterGate = gate()
      const batch = store.getState().startRemoteServerUpdates([ID])
      await flush()
      expect(store.getState().remoteServerUpdatesRunning).toBe(true)

      // Complete the first refresh while the batch is still running: queued must NOT run or be dropped,
      // and the stale first pass cannot overwrite the running update's ownership of ID.
      for (const read of firstPassReads) {
        read.released = true
        read.release()
      }
      await first
      await flush()
      expect(store.getState().remoteServerUpdatesRunning).toBe(true)
      expect(store.getState().remoteServerUpdatesChecking).toBe(false)
      expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('checking-update')
      expect(statusReads.filter((read) => !read.released)).toHaveLength(0)

      // Now finish the batch; the preserved queued pass drains immediately afterward.
      updaterGate.open()
      await flush()
      if (outcome === 'success') {
        const replacement = statusReads.find((read) => !read.released && read.selector === ID)
        expect(replacement).toBeDefined()
        replacement!.released = true
        replacement!.release()
      }
      await batch
      await flush()

      const drainedReads = statusReads.filter((read) => !read.released)
      expect(drainedReads.map((read) => read.selector).sort()).toEqual([MANAGED_ID, ID])
      await releaseStatusReads()
      await queued

      expect(store.getState().remoteServerUpdates.get(MANAGED_ID)).toMatchObject({
        phase: 'current',
        currentVersion: APP_VERSION,
        runtimeId: 'managed-new'
      })
      expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject(
        outcome === 'success'
          ? { phase: 'updated', currentVersion: APP_VERSION, runtimeId: 'runtime-new' }
          : { phase: 'failed', error: 'Download failed' }
      )
      expect(store.getState().remoteServerUpdatesChecking).toBe(false)
    }
  )

  it('returns early while checking when startRemoteServerUpdates is bound to an expectedCheck', async () => {
    listed = [server(ID)]
    hostById.set(ID, { runtimeId: 'runtime-old', appVersion: '1.2.0', updater: true })
    const store = createTestStore()
    const initialPromise = store.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseStatusReads()
    const initialCheck = await initialPromise
    expect(initialCheck).toBeDefined()

    // Start a new refresh pass and keep it in flight so remoteServerUpdatesChecking is true.
    const inflight = store.getState().refreshRemoteServerUpdates()
    await flush()
    expect(store.getState().remoteServerUpdatesChecking).toBe(true)

    updaterCalls.length = 0
    // Pass the current check revision so only the checking guard can block the start.
    await store.getState().startRemoteServerUpdates([ID], {
      revision: store.getState().remoteServerUpdatesCheckRevision
    })
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
    expect(updaterCalls).toHaveLength(0)

    await releaseStatusReads()
    await inflight
  })

  it('does not authorize the update dialog from a scoped refresh and runs a full pass before enabling Update', async () => {
    listed = [server(ID), server(MANAGED_ID)]
    hostById.set(ID, { runtimeId: 'runtime-old', appVersion: '1.2.0', updater: true })
    hostById.set(MANAGED_ID, { runtimeId: 'managed-old', appVersion: APP_VERSION, updater: true })

    // Seed initial entries so the dialog renders both rows immediately when opened.
    const initial = useAppStore.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseStatusReads()
    await initial
    statusReads.length = 0

    // Start a scoped refresh covering only MANAGED_ID and hold it in flight.
    const scoped = useAppStore.getState().refreshRemoteServerUpdates(undefined, {
      environmentIds: [MANAGED_ID],
      preserveFailureDetails: true
    })
    await flush()
    expect(statusReads.map((read) => read.selector)).toEqual([MANAGED_ID])

    // Open the dialog while the scoped pass is active.
    useAppStore.getState().setRemoteServerUpdateDialogOpen(true)
    const view = render(
      <TooltipProvider>
        <RemoteServerUpdateDialog />
      </TooltipProvider>
    )
    await act(async () => {
      await flush()
    })

    // Release ONLY the scoped pass; the dialog must keep Update disabled and run a full pass.
    await act(async () => {
      statusReads[0].released = true
      statusReads[0].release()
      await scoped
      await flush()
    })
    const updateButton = view.getByRole('button', { name: 'Update server' })
    expect(updateButton.hasAttribute('disabled')).toBe(true)
    const fullPassReads = statusReads.filter((read) => !read.released)
    expect(fullPassReads.map((read) => read.selector).sort()).toEqual([MANAGED_ID, ID])

    await act(async () => {
      await releaseStatusReads()
    })
    expect(updateButton.hasAttribute('disabled')).toBe(false)
  })

  it('reconciles uncovered listed hosts after a rejected joined refresh and honors cancellation', async () => {
    listed = [server(ID), server(MANAGED_ID)]
    useAppStore.setState({ runtimeEnvironments: listed })
    let failNextVersion = true
    window.api.updater.getVersion = async () => {
      if (failNextVersion) {
        failNextVersion = false
        throw new Error('transient version lookup failure')
      }
      return APP_VERSION
    }

    // Start a scoped pass for MANAGED_ID that will fail on updater.getVersion().
    const scoped = useAppStore
      .getState()
      .refreshRemoteServerUpdates(undefined, { environmentIds: [MANAGED_ID] })
      .catch(() => undefined)
    const cancel = joinAndReconcileRemoteServerUpdates({
      refresh: useAppStore.getState().refreshRemoteServerUpdates,
      requestedIds: [ID]
    })
    await flush()
    await scoped
    await flush()
    await releaseStatusReads()
    cancel()

    expect(statusReads.map((read) => read.selector)).toEqual([ID])
    expect(useAppStore.getState().remoteServerUpdates.has(ID)).toBe(true)
    expect(useAppStore.getState().remoteServerUpdates.has(MANAGED_ID)).toBe(false)
  })
})
