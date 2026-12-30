// Display-only offline last-seen store, upgrade/downgrade freeze lifecycle,
// main session:set/patch/patch-entries fence, recordRemoteLayoutFrame skip, and
// WorkspaceLayoutProjection + TerminalSurfaceIndex exclusion with full-recompute oracle.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '#shared/workspace-layout/layout-cache-oracle-diff'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '#shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { pureClientDraftTabKey } from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
  RemoteServerDesktopOverlayStore
} from './remote-server-desktop-overlay-store'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../orca-runtime'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'
import { REMOTE_SERVER_LAST_SEEN_FILE_NAME } from './remote-server-last-seen-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

const ipcHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      ipcHandlers.delete(channel)
    }
  }
}))

import { ipcMain } from 'electron'
import { createRendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { registerSessionHandlers } from '../../ipc/session'
import { registerSessionReadAndFlushHandlers } from '../../ipc/session-write-trace'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const ENV_ID = 'env-pure-4'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_REMOTE = 'repo-r::/srv/ws-1'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'

function makeStatusSnapshot(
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

function makePublishedWorkspace(
  worktreeId: string,
  title = 'Remote Shell'
): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: 'g-1', tabIds: ['tab-term-1', 'tab-ed-1', 'tab-br-1'] }],
    tabs: [
      {
        id: 'tab-term-1',
        kind: 'terminal',
        entityId: 'tab-term-1',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: title,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1, terminalHandle: 'h-live-1' }]
        }
      },
      {
        id: 'tab-ed-1',
        kind: 'editor',
        entityId: '/srv/ws-1/README.md',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: '/srv/ws-1/README.md',
            relativePath: 'README.md',
            worktreeId,
            language: 'markdown'
          }
        }
      },
      {
        id: 'tab-br-1',
        kind: 'browser',
        entityId: 'br-1',
        executionHostId: 'local',
        createdAt: 3,
        customTitle: 'Docs',
        color: null
      }
    ],
    editorFiles: [
      {
        filePath: '/srv/ws-1/README.md',
        relativePath: 'README.md',
        language: 'markdown'
      }
    ],
    browserTabs: [
      {
        id: 'br-1',
        label: 'Docs',
        pageIds: ['page-1'],
        createdAt: 100
      }
    ]
  }
}

function makeSessionWithTerminal(
  worktreeId: string,
  tabId: string,
  leafId: string
): WorkspaceSessionState {
  const base = getDefaultWorkspaceSession()
  return {
    ...base,
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: tabId,
          ptyId: null,
          worktreeId,
          title: 'Legacy Tab',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
    },
    unifiedTabs: {
      [worktreeId]: [
        {
          id: tabId,
          entityId: tabId,
          groupId: 'g-legacy',
          worktreeId,
          contentType: 'terminal',
          label: 'Legacy Tab',
          customLabel: null,
          color: null,
          sortOrder: 0,
          isPinned: false,
          isPreview: false,
          createdAt: 1
        }
      ]
    },
    tabGroups: {
      [worktreeId]: [
        {
          id: 'g-legacy',
          worktreeId,
          activeTabId: tabId,
          tabOrder: [tabId],
          recentTabIds: [tabId]
        }
      ]
    }
  }
}

describe('pure-client runtime:* freeze, cache exclusion, and display-only last-seen store', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pr4-last-seen-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    ipcHandlers.clear()
    vi.useRealTimers()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('handles old server -> upgraded pure-client handover -> freeze -> offline relaunch -> downgrade keeping every tab', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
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
            _meta: { runtimeId: 'rt-new' }
          })
        return {
          close: () => {
            emitter.send = null
          }
        }
      },
      applyLayout: async () => null
    })

    // 1. Old server (no layout.remoteClient.v1): not excluded, not frozen, no last-seen.
    manager.handleStatus(makeStatusSnapshot('rt-old', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    expect(manager.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(false)
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(manager.isPureClientOrFrozen(ENV_ID)).toBe(false)
    expect(manager.partitions.readLastSeenSession(HOST_ID)).toBeNull()

    // 2. Server upgrades to layout.remoteClient.v1: immediately excluded from local caches,
    //    but NOT frozen yet so legacy runtime:* remains readable while handover migrates desktop-only tabs.
    manager.handleStatus(
      makeStatusSnapshot('rt-new', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    expect(manager.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(true)
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(manager.isPureClientOrFrozen(ENV_ID)).toBe(true)
    expect(manager.partitions.readLastSeenSession(HOST_ID)).toBeNull()

    // Live snapshot arrives (including the handed-over tabs).
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-up',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: makePublishedWorkspace(WS_REMOTE, 'Upgraded Tab') }]
    })

    // 3. Handover settles -> runtime:* freezes and last-seen is persisted.
    manager.setHandoverSettled(ENV_ID, true)
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(true)
    expect(manager.partitions.readLastSeenSession(HOST_ID)?.tabsByWorktree[WS_REMOTE]).toHaveLength(
      1
    )
    manager.dispose()
    detach?.()

    // 4. Offline relaunch: fresh manager loads last-seen before any server connects.
    const offline = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    offline.partitions.initialize(dir)
    await offline.partitions.ready()
    expect(offline.isRuntimePartitionFrozen(HOST_ID)).toBe(true)
    expect(offline.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(true)
    expect(offline.isPureClientOrFrozen(ENV_ID)).toBe(true)
    expect(offline.partitions.listLastSeenHostIds()).toEqual([HOST_ID])
    expect(offline.partitions.listFrozenEnvironmentIds()).toEqual([ENV_ID])
    expect(offline.partitions.readLastSeenSession(HOST_ID)?.tabsByWorktree[WS_REMOTE]).toHaveLength(
      1
    )

    // 5. Server downgrades (verified without layout.remoteClient.v1): freeze lifts, last-seen removed,
    //    local caches re-include legacy runtime:* (which stayed untouched on disk).
    const exclusionEvents: ExecutionHostId[] = []
    offline.partitions.onExclusionChanged((hostId) => exclusionEvents.push(hostId))
    offline.handleStatus(makeStatusSnapshot('rt-downgraded', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    expect(offline.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(offline.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(false)
    expect(offline.isPureClientOrFrozen(ENV_ID)).toBe(false)
    expect(offline.partitions.readLastSeenSession(HOST_ID)).toBeNull()
    expect(exclusionEvents).toContain(HOST_ID)
    offline.dispose()
  })

  it('fences session:set, session:patch, and session:patch-entries for frozen pure-client hosts while serving last-seen on session:get', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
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
            _meta: { runtimeId: 'rt-fence' }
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
      makeStatusSnapshot('rt-fence', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-fence',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: makePublishedWorkspace(WS_REMOTE, 'Fence Tab') }]
    })

    let setCalls = 0
    let patchCalls = 0
    const diskSessions = new Map<string, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, getDefaultWorkspaceSession()]
    ])
    const store = {
      getWorkspaceSession: (hostId?: string | null) =>
        diskSessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => [...diskSessions.keys()],
      getSshTargets: () => [],
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState, hostId?: string | null) => {
            setCalls += 1
            diskSessions.set(hostId ?? LOCAL_EXECUTION_HOST_ID, next)
          },
          patchWorkspaceSession: (
            patch: Partial<WorkspaceSessionState>,
            hostId?: string | null
          ) => {
            patchCalls += 1
            const key = hostId ?? LOCAL_EXECUTION_HOST_ID
            diskSessions.set(key, {
              ...(diskSessions.get(key) ?? getDefaultWorkspaceSession()),
              ...patch
            })
          }
        }
      },
      getDesktopRelayVersion: () => 0,
      flushPendingOrThrowAsync: async () => {}
    }
    const runtime = {
      parts: { layout: { remoteServerLayouts: manager }, window: { windowOwnership: undefined } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test store/runtime stub for registerSessionHandlers.
    registerSessionHandlers(store as never, runtime as never, ipcMain)

    const fakeEvent = { sender: { id: 1, isDestroyed: () => false } }
    // Freeze via IPC channel (as renderer does after handover settles).
    await ipcHandlers.get('session:set-pure-client-frozen')!(fakeEvent, ENV_ID, true)
    expect(await ipcHandlers.get('session:list-pure-client-frozen')!(fakeEvent)).toEqual([ENV_ID])
    expect(await ipcHandlers.get('session:list-host-ids')!(fakeEvent)).toContain(HOST_ID)

    // session:get serves display-only last-seen even though runtime:<envId> is absent from diskSessions.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler returns WorkspaceSessionState.
    const read = (await ipcHandlers.get('session:get')!(
      fakeEvent,
      HOST_ID
    )) as WorkspaceSessionState
    expect(read.tabsByWorktree[WS_REMOTE]).toHaveLength(1)

    // All write channels are fenced with 0 disk writes.
    const setResult = await ipcHandlers.get('session:set')!(
      fakeEvent,
      makeSessionWithTerminal(WS_REMOTE, 'tab-x', LEAF_1),
      HOST_ID
    )
    expect(setResult).toEqual({ status: 'skipped' })
    await ipcHandlers.get('session:patch')!(fakeEvent, { activeWorktreeId: WS_REMOTE }, HOST_ID)
    const entriesResult = await ipcHandlers.get('session:patch-entries')!(
      fakeEvent,
      { fields: { activeWorktreeId: WS_REMOTE }, entries: {} },
      HOST_ID
    )
    expect(entriesResult).toEqual({ status: 'skipped' })
    expect(setCalls).toBe(0)
    expect(patchCalls).toBe(0)

    // Unfreezing (legacy/downgrade) permits writes again.
    await ipcHandlers.get('session:set-pure-client-frozen')!(fakeEvent, ENV_ID, false)
    manager.handleStatus(makeStatusSnapshot('rt-old-again', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    const afterUnfreeze = await ipcHandlers.get('session:patch-entries')!(
      fakeEvent,
      { fields: { activeWorktreeId: WS_REMOTE }, entries: {} },
      HOST_ID
    )
    expect(afterUnfreeze).toMatchObject({ status: 'applied' })
    expect(patchCalls).toBe(1)

    detach?.()
    manager.dispose()
  })

  it('preserves desktop-only unsaved editor drafts and local webview browser pages across restart without writing runtime:*', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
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
            _meta: { runtimeId: 'rt-overlay' }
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
      makeStatusSnapshot('rt-overlay', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-ov',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: makePublishedWorkspace(WS_REMOTE, 'Overlay Tab') }]
    })
    // Pre-handover stored runtime:* holds an unsaved draft migrated once when handover settles.
    const storedWithMigratedDraft: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WS_REMOTE]: [
          {
            filePath: '/srv/ws-1/README.md',
            relativePath: 'README.md',
            worktreeId: WS_REMOTE,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'unsaved migrated draft text',
            lastKnownDiskSignature: 'sig-1'
          }
        ]
      }
    }
    manager.setHandoverSettled(ENV_ID, true, storedWithMigratedDraft)

    // Save navigated local webview page (browserRuntimeEnvironmentId: null) via per-window overlay patch outside profile-state.db.
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      browserPagesSet: {
        'br-1': [
          {
            id: 'page-1',
            workspaceId: 'br-1',
            worktreeId: WS_REMOTE,
            url: 'http://127.0.0.1:41234/echo/retained-reconnect',
            title: 'Retained Cookie Page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 100,
            browserRuntimeEnvironmentId: null
          }
        ]
      }
    })
    manager.dispose()
    detach?.()

    // Restart: overlay file carries both the migrated draft and the local webview page without writing runtime:*.
    const restarted = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    restarted.partitions.initialize(dir)
    await restarted.partitions.ready()

    const read = restarted.partitions.readLastSeenSession(HOST_ID)
    expect(read).not.toBeNull()
    expect(read?.openFilesByWorktree?.[WS_REMOTE]?.[0]).toMatchObject({
      filePath: '/srv/ws-1/README.md',
      dirtyDraftContent: 'unsaved migrated draft text',
      lastKnownDiskSignature: 'sig-1',
      runtimeEnvironmentId: ENV_ID
    })
    expect(read?.browserPagesByWorkspace?.['br-1']?.[0]).toMatchObject({
      url: 'http://127.0.0.1:41234/echo/retained-reconnect',
      title: 'Retained Cookie Page',
      browserRuntimeEnvironmentId: null
    })
    expect(read?.browserTabsByWorktree?.[WS_REMOTE]?.[0]).toMatchObject({
      url: 'http://127.0.0.1:41234/echo/retained-reconnect'
    })
    // Live terminalHandle survives offline relaunch as a remote-runtime ptyId so the pane can reattach.
    const expectedPtyId = toRemoteRuntimePtyId('h-live-1', ENV_ID)
    expect(read?.tabsByWorktree?.[WS_REMOTE]?.[0]?.ptyId).toBe(expectedPtyId)
    const termTabId = read?.tabsByWorktree?.[WS_REMOTE]?.[0]?.id ?? ''
    expect(read?.terminalLayoutsByTabId?.[termTabId]?.ptyIdsByLeafId).toEqual({
      [LEAF_1]: expectedPtyId
    })
    restarted.dispose()
  })

  it("keeps a server's floating terminals out of the local floating workspace, and the text typed there", async () => {
    const dir = makeTempDir()
    const floating = 'global-floating-terminal'
    // As an older version saved it.
    writeFileSync(
      join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME),
      JSON.stringify({
        version: 1,
        servers: {
          [ENV_ID]: {
            savedAt: 1,
            workspaces: {
              [floating]: makePublishedWorkspace(floating),
              [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE)
            }
          }
        }
      })
    )
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir)
    await partitions.ready()
    const filePath = '/srv/floating/note.md'
    partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsSet: {
        [pureClientDraftTabKey(floating, filePath)]: {
          filePath,
          relativePath: 'note.md',
          worktreeId: floating,
          language: 'markdown',
          dirtyDraftContent: 'typed in the floating note'
        }
      }
    })
    partitions.setHandoverSettled(ENV_ID, true, {
      [floating]: makePublishedWorkspace(floating),
      [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE, 'Renamed')
    })

    const read = partitions.readLastSeenSession(HOST_ID)
    expect(Object.keys(read?.tabsByWorktree ?? {})).toEqual([WS_REMOTE])
    // Marked, so that windows reopen the text no tab shows.
    expect(read?.openFilesByWorktree?.[floating]).toMatchObject([
      {
        dirtyDraftContent: 'typed in the floating note',
        fromProjectMove: true,
        workspaceMissing: true
      }
    ])
    partitions.dispose()
    const saved = JSON.parse(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8'))
    expect(Object.keys(saved.servers[ENV_ID].workspaces)).toEqual([WS_REMOTE])
  })

  it('writes unsaved texts of paired servers at once when a flush asks for them, and rejects when it cannot', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
    manager.partitions.setHandoverSettled(ENV_ID, true, {
      [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE)
    })
    registerSessionReadAndFlushHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session:flush reads only this member.
      { flushPendingOrThrowAsync: async () => {} } as unknown as Store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session:flush reads only this member.
      {
        parts: { layout: { remoteServerLayouts: manager }, window: { windowOwnership: undefined } }
      } as unknown as OrcaRuntimeService,
      () => {},
      ipcMain
    )
    const filePath = '/srv/ws-1/notes.md'
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsSet: {
        [pureClientDraftTabKey(WS_REMOTE, filePath)]: {
          filePath,
          relativePath: 'notes.md',
          worktreeId: WS_REMOTE,
          language: 'markdown',
          runtimeEnvironmentId: ENV_ID,
          dirtyDraftContent: 'opened from the notice'
        }
      }
    })
    const file = join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME)
    mkdirSync(file)
    const flush = async (options?: { unsavedTexts: boolean }) =>
      ipcHandlers.get('session:flush')!(null, options)
    await expect(flush({ unsavedTexts: true })).rejects.toThrow()
    // A project move or a closed terminal waits on this one; the overlay is not theirs.
    await flush()
    rmSync(file, { recursive: true })
    await flush({ unsavedTexts: true })
    expect(readFileSync(file, 'utf8')).toContain('opened from the notice')
    manager.dispose()
  })

  it('flushes the desktop overlay on dispose even when last-seen quit flush fails', async () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir)
    await partitions.ready()

    partitions.setHandoverSettled(ENV_ID, true, {
      [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE, 'Blocked LastSeen')
    })
    const draftPath = '/srv/ws-1/notes.md'
    expect(
      partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
        draftsSet: {
          [pureClientDraftTabKey(WS_REMOTE, draftPath)]: {
            filePath: draftPath,
            relativePath: 'notes.md',
            worktreeId: WS_REMOTE,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'draft must survive lastSeen EISDIR'
          }
        }
      })
    ).toBe(true)

    expect(() => partitions.dispose()).not.toThrow()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()

    const reloaded = new RemoteServerDesktopOverlayStore()
    reloaded.initialize(dir)
    await reloaded.ready()
    expect(reloaded.getMerged(ENV_ID)?.openFilesWithDrafts?.[WS_REMOTE]?.[0]).toMatchObject({
      filePath: draftPath,
      dirtyDraftContent: 'draft must survive lastSeen EISDIR'
    })
    reloaded.dispose()
  })

  it('does not broadcast frozen: false on setHandoverSettled(envId, false) while lastSeen keeps the partition frozen', async () => {
    const dir = makeTempDir()
    const freezeEvents: { envId: string; frozen: boolean }[] = []
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir, {
      onFreezeChanged: (envId, frozen) => freezeEvents.push({ envId, frozen })
    })
    await partitions.ready()

    partitions.setHandoverSettled(ENV_ID, true, {
      [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE)
    })
    expect(freezeEvents).toEqual([{ envId: ENV_ID, frozen: true }])
    expect(partitions.isRuntimePartitionFrozen(HOST_ID)).toBe(true)

    partitions.setHandoverSettled(ENV_ID, false)
    expect(partitions.isRuntimePartitionFrozen(HOST_ID)).toBe(true)
    expect(freezeEvents).toEqual([{ envId: ENV_ID, frozen: true }])
    partitions.dispose()
  })

  it('fences frozen runtime:* on unload checkpoint, synchronously stages and flushes overlay, and hands back post-refusal text on re-pair', async () => {
    const dir = makeTempDir()
    let storedRuntimeSession = getDefaultWorkspaceSession()
    const stagedHosts: (string | undefined)[] = []
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir, {
      readStoredSession: () => storedRuntimeSession,
      onHandBackToStore: (_hostId, session) => {
        storedRuntimeSession = session
      }
    })
    await manager.partitions.ready()
    manager.partitions.setHandoverSettled(ENV_ID, true, {
      [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE)
    })

    const fakeStore = {
      getWorkspaceSession: () => storedRuntimeSession,
      flushPendingOrThrowAsync: async () => {},
      updateUI: () => {},
      parts: {
        sessionSnapshots: {
          stageWorkspaceSessionBeforeUnload: (_s: WorkspaceSessionState, hostId?: string) => {
            stagedHosts.push(hostId)
          }
        }
      }
    }
    const pureClientPartitions = {
      isRuntimePartitionFrozen: (hostId: string | null | undefined) =>
        manager.isRuntimePartitionFrozen(hostId),
      stageDesktopOverlayPatch: (
        envId: string,
        windowKey: string,
        patch: Parameters<typeof applyRemoteDesktopOverlayPatch>[3]
      ) => {
        if (!manager.partitions.isAcceptingDesktopOverlay(envId)) {
          return false
        }
        applyRemoteDesktopOverlayPatch(manager, envId, windowKey, patch)
        return true
      },
      ready: () => manager.partitions.ready(),
      flushPendingOverlayOrThrow: () => manager.partitions.overlay.flushPendingOrThrow()
    }
    const checkpoints = createRendererShutdownCheckpointService(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test store stub for checkpoint service.
      fakeStore as never,
      () => [],
      undefined,
      undefined,
      pureClientPartitions
    )

    const draftPath = '/srv/ws-1/README.md'
    const draftKey = pureClientDraftTabKey(WS_REMOTE, draftPath)
    const stageRes = checkpoints.stage({
      sessions: [
        { state: makeSessionWithTerminal(WS_REMOTE, 'tab-shadow', LEAF_1), hostId: HOST_ID }
      ],
      ui: {},
      pureClientOverlays: [
        {
          environmentId: ENV_ID,
          patch: {
            draftsSet: {
              [draftKey]: {
                filePath: draftPath,
                relativePath: 'README.md',
                worktreeId: WS_REMOTE,
                language: 'markdown',
                runtimeEnvironmentId: ENV_ID,
                dirtyDraftContent: 'post-refusal-edit'
              }
            }
          }
        }
      ]
    })
    expect(stageRes.staged).toEqual({ ok: true })
    await expect(stageRes.durable).resolves.toEqual({ ok: true })
    expect(stagedHosts).not.toContain(HOST_ID)

    const onDisk = readFileSync(join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')
    expect(onDisk).toContain('post-refusal-edit')

    // Re-pair retires the connection and hands back the latest post-refusal text into stored session.
    manager.partitions.onConnectionRetired(ENV_ID)
    expect(storedRuntimeSession.openFilesByWorktree?.[WS_REMOTE]?.[0]?.dirtyDraftContent).toBe(
      'post-refusal-edit'
    )

    // Overlay IPC returns false once the partition is no longer accepting overlay patches.
    registerSessionReadAndFlushHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow stub for overlay handler.
      { flushPendingOrThrowAsync: async () => {} } as unknown as Store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow stub for overlay handler.
      {
        parts: { layout: { remoteServerLayouts: manager }, window: { windowOwnership: undefined } }
      } as unknown as OrcaRuntimeService,
      () => {},
      ipcMain
    )
    const accepted = await ipcHandlers.get('session:save-pure-client-desktop-overlay')!(
      { sender: { id: 1 } },
      ENV_ID,
      { draftsSet: {} }
    )
    expect(accepted).toBe(false)
    manager.dispose()
  })
})
