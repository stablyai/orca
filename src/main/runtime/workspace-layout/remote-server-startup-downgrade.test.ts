import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
  RemoteServerDesktopOverlayStore
} from './remote-server-desktop-overlay-store'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'
import {
  REMOTE_SERVER_LAST_SEEN_FILE_NAME,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

const ENV_ID = 'env-startup-downgrade'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_A = 'repo-r::/srv/ws-a'
const WS_B = 'repo-r::/srv/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'

function makeStatus(
  capabilities: readonly string[],
  runtimeId = 'rt-old'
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

function makeWorkspaceA(withUnknownTab = false): PublishedWorkspaceLayout {
  const terminalTab: PublishedWorkspaceLayout['tabs'][number] = {
    id: 'tab-term-a',
    kind: 'terminal',
    entityId: 'tab-term-a',
    executionHostId: 'local',
    createdAt: 1,
    customTitle: 'Shell A',
    color: null,
    terminal: {
      root: { type: 'leaf', leafId: LEAF_1 },
      panes: [{ leafId: LEAF_1 }]
    }
  }
  const unknownTab: PublishedWorkspaceLayout['tabs'][number] = {
    id: 'tab-future-a',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a newer server's unknown tab kind.
    kind: 'future-kind' as PublishedWorkspaceLayout['tabs'][number]['kind'],
    entityId: 'future-entity-a',
    executionHostId: 'local',
    createdAt: 2,
    customTitle: 'Future A',
    color: null
  }
  const tabs = withUnknownTab ? [unknownTab, terminalTab] : [terminalTab]
  return {
    worktreeId: WS_A,
    groups: [{ id: 'g-a', tabIds: tabs.map((tab) => tab.id) }],
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

function makeWorkspaceB(): PublishedWorkspaceLayout {
  return {
    worktreeId: WS_B,
    groups: [{ id: 'g-b', tabIds: ['tab-ed-b'] }],
    tabs: [
      {
        id: 'tab-ed-b',
        kind: 'editor',
        entityId: '/srv/ws-b/notes.md',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: '/srv/ws-b/notes.md',
            relativePath: 'notes.md',
            worktreeId: WS_B,
            language: 'markdown'
          }
        }
      }
    ],
    editorFiles: [
      { filePath: '/srv/ws-b/notes.md', relativePath: 'notes.md', language: 'markdown' }
    ],
    browserTabs: []
  }
}

async function seedSavedFiles(dir: string, withUnknownTab = false): Promise<void> {
  const lastSeen = new RemoteServerLastSeenStore(200)
  lastSeen.initialize(dir)
  await lastSeen.ready()
  lastSeen.update(ENV_ID, { [WS_A]: makeWorkspaceA(withUnknownTab), [WS_B]: makeWorkspaceB() })
  lastSeen.dispose()

  const overlay = new RemoteServerDesktopOverlayStore(200)
  overlay.initialize(dir)
  await overlay.ready()
  overlay.applyPatch(ENV_ID, MAIN_WINDOW_KEY, {
    draftsSet: {
      [pureClientDraftTabKey(WS_B, '/srv/ws-b/notes.md')]: {
        filePath: '/srv/ws-b/notes.md',
        relativePath: 'notes.md',
        worktreeId: WS_B,
        language: 'markdown',
        runtimeEnvironmentId: ENV_ID,
        dirtyDraftContent: 'unsaved draft in workspace B',
        lastKnownDiskSignature: 'sig-b'
      }
    }
  })
  overlay.dispose()
}

describe('startup downgrade before partitions.ready()', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-startup-downgrade-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('defers downgrade handback until partitions.ready() when transport attaches with an initial verified old-server status', async () => {
    const dir = makeTempDir()
    await seedSavedFiles(dir, false)

    const handBacks: WorkspaceSessionState[] = []
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir, {
      readStoredSession: () => getDefaultWorkspaceSession(),
      onHandBackToStore: (_hostId, session) => handBacks.push(session)
    })

    // Immediately attach transport (mirroring main-process-runtime-service startup) before partitions.ready() resolves.
    const oldStatus = makeStatus([LAYOUT_INTENTS_RUNTIME_CAPABILITY])
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [oldStatus],
      getStatus: () => oldStatus,
      subscribeLayout: async () => ({ close: () => {} }),
      applyLayout: async () => null
    })

    await manager.partitions.ready()

    expect(handBacks).toHaveLength(1)
    expect(handBacks[0]?.tabsByWorktree[WS_A]).toHaveLength(1)
    expect(handBacks[0]?.openFilesByWorktree?.[WS_B]?.[0]).toMatchObject({
      filePath: '/srv/ws-b/notes.md',
      dirtyDraftContent: 'unsaved draft in workspace B',
      lastKnownDiskSignature: 'sig-b'
    })
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)

    detach()
    manager.dispose()
  })

  it('preserves raw last-seen and overlay on disk when an initial startup downgrade finds an incomplete projection', async () => {
    const dir = makeTempDir()
    await seedSavedFiles(dir, true)
    const rawLastSeenBefore = readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')
    const rawOverlayBefore = readFileSync(
      join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME),
      'utf8'
    )

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handBacks: WorkspaceSessionState[] = []
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir, {
      readStoredSession: () => getDefaultWorkspaceSession(),
      onHandBackToStore: (_hostId, session) => handBacks.push(session)
    })

    const oldStatus = makeStatus([LAYOUT_INTENTS_RUNTIME_CAPABILITY])
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [oldStatus],
      getStatus: () => oldStatus,
      subscribeLayout: async () => ({ close: () => {} }),
      applyLayout: async () => null
    })

    await manager.partitions.ready()
    expect(handBacks).toHaveLength(0)
    expect(warnSpy).toHaveBeenCalled()

    detach()
    manager.dispose()

    expect(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')).toBe(
      rawLastSeenBefore
    )
    expect(
      Object.values(
        JSON.parse(readFileSync(join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8'))
          .servers[ENV_ID].byWindow
      )
    ).toEqual(Object.values(JSON.parse(rawOverlayBefore).servers[ENV_ID].byWindow))
  })

  it('cancels a pending startup downgrade when transport detaches or the server activates pure-client before ready()', async () => {
    // 1. Detach cancels pending downgrade before ready().
    const dir1 = makeTempDir()
    await seedSavedFiles(dir1, false)
    const handBacks1: WorkspaceSessionState[] = []
    const manager1 = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager1.partitions.initialize(dir1, {
      readStoredSession: () => getDefaultWorkspaceSession(),
      onHandBackToStore: (_hostId, session) => handBacks1.push(session)
    })
    const oldStatus = makeStatus([LAYOUT_INTENTS_RUNTIME_CAPABILITY])
    const detach1 = manager1.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [oldStatus],
      getStatus: () => oldStatus,
      subscribeLayout: async () => ({ close: () => {} }),
      applyLayout: async () => null
    })
    detach1()
    await manager1.partitions.ready()
    expect(handBacks1).toHaveLength(0)
    expect(
      manager1.partitions.readLastSeenSession(HOST_ID)?.openFilesByWorktree?.[WS_B]?.[0]
    ).toMatchObject({
      filePath: '/srv/ws-b/notes.md',
      dirtyDraftContent: 'unsaved draft in workspace B'
    })
    manager1.dispose()

    // 2. Pure-client activation before ready() cancels pending downgrade.
    const dir2 = makeTempDir()
    await seedSavedFiles(dir2, false)
    const handBacks2: WorkspaceSessionState[] = []
    const manager2 = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager2.partitions.initialize(dir2, {
      readStoredSession: () => getDefaultWorkspaceSession(),
      onHandBackToStore: (_hostId, session) => handBacks2.push(session)
    })
    let currentStatus = oldStatus
    const detach2 = manager2.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [currentStatus],
      getStatus: () => currentStatus,
      subscribeLayout: async () => ({ close: () => {} }),
      applyLayout: async () => null
    })
    currentStatus = makeStatus(
      [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY],
      'rt-new'
    )
    manager2.handleStatus(currentStatus)
    await manager2.partitions.ready()
    expect(handBacks2).toHaveLength(0)
    expect(manager2.isPureClientEnvironment(ENV_ID)).toBe(true)
    expect(
      manager2.partitions.readLastSeenSession(HOST_ID)?.openFilesByWorktree?.[WS_B]?.[0]
    ).toMatchObject({
      filePath: '/srv/ws-b/notes.md',
      dirtyDraftContent: 'unsaved draft in workspace B'
    })
    detach2()
    manager2.dispose()
  })

  it('preserves saved desktop-only browser pages when setHandoverSettled fires before overlay disk load finishes', async () => {
    const dir = makeTempDir()
    const savedPage: PersistedBrowserPage = {
      id: 'page-survives',
      workspaceId: 'br-survives',
      worktreeId: WS_A,
      url: 'https://example.com/docs',
      title: 'Docs',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: null
    }
    const writer = new RemoteServerDesktopOverlayStore(0)
    writer.initialize(dir)
    await writer.ready()
    writer.applyPatch(ENV_ID, MAIN_WINDOW_KEY, { browserPagesSet: { 'br-survives': [savedPage] } })
    writer.dispose()

    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir, { getLiveWindowKeys: () => [MAIN_WINDOW_KEY] })
    // Race: handover settles before async loadFromDisk resolves.
    partitions.setHandoverSettled(ENV_ID, true, null, null, MAIN_WINDOW_KEY)
    await partitions.ready()
    await Promise.resolve()
    expect(partitions.readDesktopOverlay(ENV_ID)?.browserPagesByWorkspace?.['br-survives']).toEqual(
      [savedPage]
    )
    partitions.dispose()

    const reloaded = new RemoteServerDesktopOverlayStore()
    reloaded.initialize(dir)
    await reloaded.ready()
    expect(reloaded.getMerged(ENV_ID)?.browserPagesByWorkspace?.['br-survives']).toEqual([
      savedPage
    ])
    reloaded.dispose()
  })
})
