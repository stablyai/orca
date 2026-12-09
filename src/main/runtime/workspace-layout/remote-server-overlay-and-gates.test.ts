// PR 4 review fix tests: M1 (per-window overlay merge), M2 (migrate-once drafts), M3 (unbound offline copy),
// S1 (all-live-windows handover freeze), S2 (recordRemoteLayoutFrame skip), S4 (O(changed) structural commits),
// and S6 (downgrade hands offline copy + overlay back into runtime:*).

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from './remote-server-desktop-overlay-store'
import {
  projectLastSeenWorkspaceSession,
  REMOTE_SERVER_LAST_SEEN_FILE_NAME
} from './remote-server-last-seen-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

const capturedSubArgs = vi.hoisted(
  (): {
    recordLayoutFrame: ((environmentId: string, method: string, response: unknown) => void) | null
  } => ({ recordLayoutFrame: null })
)

const recordRemoteLayoutFrameSpy = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))
vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('../../remote-layout-snapshot/remote-layout-snapshot-recorder', () => ({
  recordRemoteLayoutFrame: recordRemoteLayoutFrameSpy
}))
vi.mock(
  '../../ipc/runtime-environments/subscriptions/runtime-environment-subscription-handlers',
  () => ({
    registerRuntimeEnvironmentSubscriptionHandlers: (args: {
      recordLayoutFrame: (environmentId: string, method: string, response: unknown) => void
    }) => {
      capturedSubArgs.recordLayoutFrame = args.recordLayoutFrame
    }
  })
)
vi.mock(
  '../../ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers',
  () => ({
    registerRuntimeEnvironmentConnectivityHandlers: vi.fn(),
    registerRuntimeEnvironmentPassiveHandlers: vi.fn()
  })
)
vi.mock(
  '../../ipc/runtime-environments/port-forwarding/runtime-environment-port-forward-handlers',
  () => ({
    forgetPortForwardsOfRemovedEnvironments: vi.fn(async () => {}),
    registerRuntimeEnvironmentPortForwardHandlers: vi.fn()
  })
)
vi.mock('../../ipc/runtime-environments/lazy-runtime-environment-handlers', () => ({
  registerLazyRuntimeEnvironmentHandlers: vi.fn()
}))
vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-preference', () => ({
  watchRuntimeEnvironmentPreference: vi.fn(() => () => {})
}))
vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-removed-transports', () => ({
  createRemovedRuntimeEnvironmentReconciler: vi.fn(() => ({ request: vi.fn(), stop: vi.fn() }))
}))
vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-session-reconcile', () => ({
  reconcileOrphanedRuntimeSessions: vi.fn()
}))
vi.mock('../../ipc/runtime-environments/catalog/runtime-known-host-ids', () => ({
  readKnownRuntimeHostIds: vi.fn(async () => new Set<string>())
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: vi.fn(async () => [])
}))
vi.mock('../../ipc/ssh/ssh-host-user-disconnect', () => ({
  holdLaunchReconnectOptOuts: vi.fn(async () => {})
}))

import { registerRuntimeEnvironmentHandlers } from '../../ipc/runtime-environments/runtime-environments'

const ENV_ID = 'env-review-4'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_1 = 'repo-1::/srv/ws-1'
const WS_2 = 'repo-1::/srv/ws-2'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pr4-review-'))
  tempDirs.push(dir)
  return dir
}

function makePublishedWorkspace(
  worktreeId: string,
  title: string,
  options?: { ptyId?: string; ptyGeneration?: number; terminalHandle?: string; browserId?: string }
): PublishedWorkspaceLayout {
  const browserId = options?.browserId ?? `br-${worktreeId}`
  return {
    worktreeId,
    groups: [{ id: 'grp-1', tabIds: [`tab-${worktreeId}`, `ed-${worktreeId}`, browserId] }],
    tabs: [
      {
        id: `tab-${worktreeId}`,
        kind: 'terminal',
        entityId: `term-${worktreeId}`,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 100,
        customTitle: title,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [
            {
              leafId: LEAF_1,
              ...(options?.ptyId ? { ptyId: options.ptyId } : {}),
              ...(options?.ptyGeneration !== undefined
                ? { ptyGeneration: options.ptyGeneration }
                : {}),
              ...(options?.terminalHandle ? { terminalHandle: options.terminalHandle } : {})
            }
          ]
        }
      },
      {
        id: `ed-${worktreeId}`,
        kind: 'editor',
        entityId: `/srv/${worktreeId}/README.md`,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 101,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: `/srv/${worktreeId}/README.md`,
            relativePath: 'README.md',
            worktreeId,
            language: 'markdown'
          }
        }
      },
      {
        id: browserId,
        kind: 'browser',
        entityId: browserId,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 102,
        customTitle: 'Example',
        color: null
      }
    ],
    editorFiles: [
      {
        filePath: `/srv/${worktreeId}/README.md`,
        relativePath: 'README.md',
        language: 'markdown'
      }
    ],
    browserTabs: [
      {
        id: browserId,
        label: 'Example',
        pageIds: ['page-1'],
        createdAt: 102
      }
    ]
  }
}

function makeStatus(
  runtimeId: string,
  capabilities: readonly string[]
): Parameters<RemoteServerLayoutManager['handleStatus']>[0] {
  return {
    environmentId: ENV_ID,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId,
      capabilities: [...capabilities],
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 0,
      liveLeafCount: 0
    }
  }
}

function createConnectedManager(
  dir: string,
  hooks?: Parameters<RemoteServerLayoutManager['partitions']['initialize']>[1]
) {
  const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  manager.partitions.initialize(dir, hooks)
  const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
  const detach = manager.attachTransport({
    onStatusChanged: () => () => {},
    getInitialStatuses: () => [],
    getStatus: () => null,
    subscribeLayout: async (_envId, callbacks) => {
      emitter.send = (frame) =>
        callbacks.onResponse({
          id: 'sub',
          ok: true,
          result: frame,
          _meta: { runtimeId: 'rt-1' }
        })
      return {
        close: () => {
          emitter.send = null
        }
      }
    },
    applyLayout: async () => null
  })
  manager.handleStatus(
    makeStatus('rt-1', [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY])
  )
  return { manager, emitter, detach }
}

afterEach(() => {
  recordRemoteLayoutFrameSpy.mockReset()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('PR 4 review fixes (M1-M3, S1, S2, S4, S6)', () => {
  it('M1: merges unsaved drafts and local browser pages per window so sibling windows never overwrite each other', async () => {
    const dir = makeTempDir()
    const liveWindows = ['main', 'win-popout']
    const { manager, emitter, detach } = createConnectedManager(dir, {
      getLiveWindowKeys: () => liveWindows
    })
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-m1',
      seq: 1,
      workspaces: [
        { key: WS_1, layout: makePublishedWorkspace(WS_1, 'WS1', { browserId: 'br-1' }) },
        { key: WS_2, layout: makePublishedWorkspace(WS_2, 'WS2', { browserId: 'br-2' }) }
      ]
    })
    manager.setHandoverSettled(ENV_ID, true, null, 'main')
    manager.setHandoverSettled(ENV_ID, true, null, 'win-popout')

    const key1 = pureClientDraftTabKey(WS_1, `/srv/${WS_1}/README.md`)
    const key2 = pureClientDraftTabKey(WS_2, `/srv/${WS_2}/README.md`)

    // main saves ws1 draft + local browser page; win-popout saves ws2 draft + local browser page.
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsInitialized: true,
      draftsSet: {
        [key1]: {
          filePath: `/srv/${WS_1}/README.md`,
          relativePath: 'README.md',
          worktreeId: WS_1,
          language: 'markdown',
          runtimeEnvironmentId: ENV_ID,
          dirtyDraftContent: 'draft from main'
        }
      },
      browserPagesSet: {
        'br-1': [
          {
            id: 'p1',
            workspaceId: 'br-1',
            worktreeId: WS_1,
            url: 'http://localhost:3001',
            title: 'Main Local Page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            browserRuntimeEnvironmentId: null
          }
        ]
      }
    })
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'win-popout', {
      draftsInitialized: true,
      draftsSet: {
        [key2]: {
          filePath: `/srv/${WS_2}/README.md`,
          relativePath: 'README.md',
          worktreeId: WS_2,
          language: 'markdown',
          runtimeEnvironmentId: ENV_ID,
          dirtyDraftContent: 'draft from popout'
        }
      },
      browserPagesSet: {
        'br-2': [
          {
            id: 'p2',
            workspaceId: 'br-2',
            worktreeId: WS_2,
            url: 'http://localhost:3002',
            title: 'Popout Local Page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 2,
            browserRuntimeEnvironmentId: null
          }
        ]
      }
    })

    // main saves its file (removes key1) — win-popout's draft and page MUST remain untouched!
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', { draftsRemove: [key1] })

    // Persist and reload from separate overlay file.
    manager.dispose()
    detach?.()

    const reloaded = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    reloaded.partitions.initialize(dir)
    await reloaded.partitions.ready()
    const projected = reloaded.partitions.readLastSeenSession(HOST_ID)
    expect(projected?.openFilesByWorktree?.[WS_1]?.[0]?.dirtyDraftContent).toBeUndefined()
    expect(projected?.openFilesByWorktree?.[WS_2]?.[0]?.dirtyDraftContent).toBe('draft from popout')
    expect(projected?.browserPagesByWorkspace?.['br-1']?.[0]?.url).toBe('http://localhost:3001')
    expect(projected?.browserPagesByWorkspace?.['br-2']?.[0]?.url).toBe('http://localhost:3002')
    // Separate overlay file exists independently of last-seen layout file (S3).
    expect(readFileSync(join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')).toContain(
      'draft from popout'
    )
    expect(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')).not.toContain(
      'draft from popout'
    )
    reloaded.dispose()
  })

  it('M2: migrates pre-handover drafts once and never resurrects them from the frozen runtime:* partition after save', async () => {
    const dir = makeTempDir()
    const storedWithStaleDraft: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WS_1]: [
          {
            filePath: `/srv/${WS_1}/README.md`,
            relativePath: 'README.md',
            worktreeId: WS_1,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'STALE PRE-HANDOVER DRAFT'
          }
        ]
      }
    }
    const { manager, emitter, detach } = createConnectedManager(dir, {
      readStoredSession: () => storedWithStaleDraft
    })
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-m2',
      seq: 1,
      workspaces: [{ key: WS_1, layout: makePublishedWorkspace(WS_1, 'M2 Tab') }]
    })
    manager.setHandoverSettled(ENV_ID, true, storedWithStaleDraft)

    // Immediately after freeze, migrated draft is available in the overlay.
    expect(
      manager.partitions.readLastSeenSession(HOST_ID, storedWithStaleDraft)?.openFilesByWorktree?.[
        WS_1
      ]?.[0]?.dirtyDraftContent
    ).toBe('STALE PRE-HANDOVER DRAFT')

    // User saves the file after handover -> renderer removes the draft from the overlay.
    const key1 = pureClientDraftTabKey(WS_1, `/srv/${WS_1}/README.md`)
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', { draftsRemove: [key1] })
    manager.dispose()
    detach?.()

    // Relaunch: frozen runtime:* partition on disk STILL holds STALE PRE-HANDOVER DRAFT,
    // yet readLastSeenSession MUST NOT resurrect it.
    const restarted = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    restarted.partitions.initialize(dir, { readStoredSession: () => storedWithStaleDraft })
    await restarted.partitions.ready()
    const afterRelaunch = restarted.partitions.readLastSeenSession(HOST_ID, storedWithStaleDraft)
    expect(afterRelaunch?.openFilesByWorktree?.[WS_1]?.[0]?.dirtyDraftContent).toBeUndefined()
    restarted.dispose()
  })

  it('M3: strips live terminal handles, ptyIds, and generations when saving and projecting the offline copy', async () => {
    const dir = makeTempDir()
    const { manager, emitter, detach } = createConnectedManager(dir)
    await manager.partitions.ready()
    const liveLayout = makePublishedWorkspace(WS_1, 'Live Shell', {
      ptyId: 'server-pty-live',
      ptyGeneration: 4,
      terminalHandle: 'h-live-1'
    })
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-m3',
      seq: 1,
      workspaces: [{ key: WS_1, layout: liveLayout }]
    })
    manager.setHandoverSettled(ENV_ID, true)
    manager.dispose()
    detach?.()

    // Persisted JSON on disk must contain no live handles or pty bindings.
    const diskJson = readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')
    expect(diskJson).not.toContain('h-live-1')
    expect(diskJson).not.toContain('server-pty-live')
    expect(diskJson).not.toContain('ptyGeneration')

    // Even direct projection of a raw live layout strips every handle/binding.
    const projected = projectLastSeenWorkspaceSession(ENV_ID, { [WS_1]: liveLayout })
    const termTab = projected.tabsByWorktree[WS_1]?.[0]
    expect(termTab?.ptyId).toBeNull()
    expect(projected.terminalLayoutsByTabId[termTab!.id]?.ptyIdsByLeafId ?? {}).toEqual({})
  })

  it('S1: does not freeze runtime:* until every live window settles handover (or pending sibling closes)', async () => {
    const dir = makeTempDir()
    let liveWindows = ['main', 'win-popout']
    const { manager, emitter, detach } = createConnectedManager(dir, {
      getLiveWindowKeys: () => liveWindows
    })
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-s1',
      seq: 1,
      workspaces: [{ key: WS_1, layout: makePublishedWorkspace(WS_1, 'S1 Tab') }]
    })

    // Only main settles while win-popout still has pending handover -> NOT frozen yet!
    manager.setHandoverSettled(ENV_ID, true, null, 'main')
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)

    // Case A: win-popout settles -> NOW frozen.
    manager.setHandoverSettled(ENV_ID, true, null, 'win-popout')
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(true)

    // Reset and test Case B: win-popout closes before settling -> promotes to frozen!
    manager.setHandoverSettled(ENV_ID, false, null, 'main')
    manager.setHandoverSettled(ENV_ID, false, null, 'win-popout')
    manager.partitions.onEnvironmentRemoved(ENV_ID)
    manager.partitions.onPureClientActivated(ENV_ID)
    manager.setHandoverSettled(ENV_ID, true, null, 'main')
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)

    liveWindows = ['main']
    manager.onWindowClosed('win-popout')
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(true)

    manager.dispose()
    detach?.()
  })

  it('S2: skips recordRemoteLayoutFrame for pure-client hosts while still recording for legacy hosts', async () => {
    const dir = makeTempDir()
    const { manager, detach } = createConnectedManager(dir)
    const fakeStore = { getSshTargets: () => [] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow store stub for registerRuntimeEnvironmentHandlers.
    const storeStub: Parameters<typeof registerRuntimeEnvironmentHandlers>[0] = fakeStore as never
    await registerRuntimeEnvironmentHandlers(
      storeStub,
      () => null,
      Promise.resolve(),
      (id) => manager.isPureClientOrFrozen(id)
    )
    expect(capturedSubArgs.recordLayoutFrame).not.toBeNull()

    // Pure-client host is skipped.
    capturedSubArgs.recordLayoutFrame!(ENV_ID, 'layout.subscribe', { ok: true, result: {} })
    expect(recordRemoteLayoutFrameSpy).not.toHaveBeenCalled()

    // Legacy (non-pure-client) host still records normally.
    capturedSubArgs.recordLayoutFrame!('env-legacy-old', 'layout.subscribe', {
      ok: true,
      result: {}
    })
    expect(recordRemoteLayoutFrameSpy).toHaveBeenCalledTimes(1)
    expect(recordRemoteLayoutFrameSpy).toHaveBeenCalledWith(
      fakeStore,
      'env-legacy-old',
      'layout.subscribe',
      { ok: true, result: {} }
    )
    manager.dispose()
    detach?.()
  })

  it('S4: structural commit updates only the changed workspace without snapshotting or stringifying the whole server', async () => {
    const dir = makeTempDir()
    const { manager, emitter, detach } = createConnectedManager(dir)
    await manager.partitions.ready()
    const workspaces = Array.from({ length: 120 }, (_, i) => {
      const key = `repo-1::/srv/ws-${i}`
      return { key, layout: makePublishedWorkspace(key, `Tab ${i}`) }
    })
    emitter.send?.({ type: 'snapshot', epoch: 'ep-s4', seq: 1, workspaces })
    manager.setHandoverSettled(ENV_ID, true)

    const cache = manager.cacheFor(ENV_ID)!
    const snapshotSpy = vi.spyOn(cache, 'snapshot')
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    try {
      const targetKey = 'repo-1::/srv/ws-42'
      const updatedLayout = makePublishedWorkspace(targetKey, 'Tab 42 Renamed')
      emitter.send?.({
        type: 'records',
        epoch: 'ep-s4',
        seq: 2,
        workspaces: [{ key: targetKey, change: 'layout', layout: updatedLayout }]
      })
      // Must NOT snapshot all 120 workspaces or stringify the whole server!
      expect(snapshotSpy).not.toHaveBeenCalled()
      expect(stringifySpy).toHaveBeenCalledTimes(1)
      expect(
        manager.partitions.readLastSeenSession(HOST_ID)?.tabsByWorktree?.[targetKey]?.[0]
          ?.customTitle
      ).toBe('Tab 42 Renamed')
    } finally {
      snapshotSpy.mockRestore()
      stringifySpy.mockRestore()
      manager.dispose()
      detach?.()
    }
  })

  it('S6: hands offline copy and overlay drafts/pages back to runtime:* store on verified downgrade', async () => {
    const dir = makeTempDir()
    const handedBack = new Map<ExecutionHostId, WorkspaceSessionState>()
    const { manager, emitter, detach } = createConnectedManager(dir, {
      onHandBackToStore: (hostId, session) => {
        handedBack.set(hostId, session)
      }
    })
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-s6',
      seq: 1,
      workspaces: [
        {
          key: WS_1,
          layout: makePublishedWorkspace(WS_1, 'Tab Created While Frozen', {
            terminalHandle: 'h-live-9',
            browserId: 'br-s6'
          })
        }
      ]
    })
    manager.setHandoverSettled(ENV_ID, true)
    const key1 = pureClientDraftTabKey(WS_1, `/srv/${WS_1}/README.md`)
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsSet: {
        [key1]: {
          filePath: `/srv/${WS_1}/README.md`,
          relativePath: 'README.md',
          worktreeId: WS_1,
          language: 'markdown',
          runtimeEnvironmentId: ENV_ID,
          dirtyDraftContent: 'draft created while frozen'
        }
      },
      browserPagesSet: {
        'br-s6': [
          {
            id: 'p-s6',
            workspaceId: 'br-s6',
            worktreeId: WS_1,
            url: 'http://localhost:9999',
            title: 'Frozen Local Page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            browserRuntimeEnvironmentId: null
          }
        ]
      }
    })

    // Server downgrades (verified without layout.remoteClient.v1).
    manager.handleStatus(makeStatus('rt-old', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))

    const written = handedBack.get(HOST_ID)
    expect(written).toBeDefined()
    expect(written?.tabsByWorktree?.[WS_1]?.[0]?.customTitle).toBe('Tab Created While Frozen')
    expect(written?.tabsByWorktree?.[WS_1]?.[0]?.ptyId).toBeNull()
    expect(written?.openFilesByWorktree?.[WS_1]?.[0]?.dirtyDraftContent).toBe(
      'draft created while frozen'
    )
    expect(written?.browserPagesByWorkspace?.['br-s6']?.[0]?.url).toBe('http://localhost:9999')
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(manager.partitions.hasLastSeen(ENV_ID)).toBe(false)

    manager.dispose()
    detach?.()
  })
})
