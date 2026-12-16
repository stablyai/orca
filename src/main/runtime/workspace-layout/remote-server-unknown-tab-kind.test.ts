import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { toWebTerminalSurfaceTabId } from '../../../shared/workspace-layout/terminal-surface-id'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
  RemoteServerDesktopOverlayStore
} from './remote-server-desktop-overlay-store'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { RemoteServerLayoutManager } from './remote-server-layout-client'
import {
  projectLastSeenWorkspaceSession,
  REMOTE_SERVER_LAST_SEEN_FILE_NAME,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV_ID = 'env-future-kind'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_A = 'repo-r::/srv/ws-a'
const WS_B = 'repo-r::/srv/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function unknownTab(id: string, kind = 'future-kind'): PublishedWorkspaceLayout['tabs'][number] {
  return {
    id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a newer server's unknown tab kind.
    kind: kind as PublishedWorkspaceLayout['tabs'][number]['kind'],
    entityId: `${id}-entity`,
    executionHostId: 'local',
    createdAt: 4,
    customTitle: 'Future Tab',
    color: null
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
        entityId: '/srv/ws-a/README.md',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: '/srv/ws-a/README.md',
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
      { filePath: '/srv/ws-a/README.md', relativePath: 'README.md', language: 'markdown' }
    ],
    browserTabs: [{ id: 'br-1', label: 'Docs', pageIds: ['page-1'], createdAt: 100 }]
  }
}

describe('unknown server tab kinds (forward compatibility)', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-unknown-tab-kind-'))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1'))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drops unknown tab kinds from last-seen projection without failing other tabs/workspaces, keeps disk raw, and skips incomplete downgrade handback', async () => {
    const dir = makeTempDir()
    const baseWs = makePublishedWorkspace(WS_A, 'Known Shell')
    const futureTab = unknownTab('tab-future-1')
    const futureOnlyTab = unknownTab('tab-future-only')
    const mixedWs: PublishedWorkspaceLayout = {
      ...baseWs,
      groups: [
        { id: 'g-1', tabIds: [futureTab.id, ...baseWs.groups[0]!.tabIds] },
        { id: 'g-future', tabIds: [futureOnlyTab.id] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g-1' },
        second: { type: 'leaf', groupId: 'g-future' }
      },
      tabs: [futureTab, ...baseWs.tabs, futureOnlyTab]
    }
    const normalWs = makePublishedWorkspace(WS_B, 'Second Workspace Shell')

    const writer = new RemoteServerLastSeenStore(200)
    writer.initialize(dir)
    await writer.ready()
    writer.update(ENV_ID, { [WS_A]: mixedWs, [WS_B]: normalWs })
    writer.dispose()

    const rawBefore = readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')
    expect(rawBefore).toContain('future-kind')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handBacks: WorkspaceSessionState[] = []
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir, {
      onHandBackToStore: (_hostId, session) => handBacks.push(session)
    })
    await partitions.ready()

    const projected = partitions.readLastSeenSession(HOST_ID)
    expect(projected).not.toBeNull()
    expect(projected?.tabsByWorktree[WS_A]).toHaveLength(1)
    expect(projected?.openFilesByWorktree?.[WS_A]).toHaveLength(1)
    expect(projected?.browserTabsByWorktree?.[WS_A]).toHaveLength(1)
    expect(projected?.unifiedTabs?.[WS_A]?.map((tab) => tab.id)).not.toContain(futureTab.id)
    expect(projected?.unifiedTabs?.[WS_A]?.map((tab) => tab.id)).not.toContain(futureOnlyTab.id)
    // Group with only unknown tabs is dropped; mixed group drops the unknown tab id and picks a known active tab.
    expect(projected?.tabGroups?.[WS_A]?.map((group) => group.id)).toEqual(['g-1'])
    expect(projected?.tabGroups?.[WS_A]?.[0]?.tabOrder).not.toContain(futureTab.id)
    expect(projected?.tabGroups?.[WS_A]?.[0]?.activeTabId).not.toBe(futureTab.id)
    expect(projected?.activeTabIdByWorktree?.[WS_A]).not.toBe(futureTab.id)
    expect(projected?.tabGroupLayouts?.[WS_A]).toEqual({ type: 'leaf', groupId: 'g-1' })
    // Second normal workspace is completely intact.
    expect(projected?.tabsByWorktree[WS_B]).toHaveLength(1)

    // Repeated reads do not spam warnings, and disk file remains untouched.
    const warnsAfterFirstRead = warnSpy.mock.calls.length
    expect(warnsAfterFirstRead).toBe(1)
    partitions.readLastSeenSession(HOST_ID)
    expect(warnSpy.mock.calls.length).toBe(warnsAfterFirstRead)
    expect(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')).toBe(rawBefore)

    // Downgrade must not feed an incomplete projection into destructive handback.
    partitions.onPureClientDowngraded(ENV_ID)
    expect(handBacks).toHaveLength(0)

    partitions.dispose()
  })

  it('preserves saved overlay and raw last-seen on disk across restart when downgrade handback is skipped as incomplete', async () => {
    const dir = makeTempDir()
    const baseWsA = makePublishedWorkspace(WS_A, 'Workspace A Shell')
    const futureTab = unknownTab('tab-future-a')
    const wsAWithUnknown: PublishedWorkspaceLayout = {
      ...baseWsA,
      groups: [{ id: 'g-1', tabIds: [futureTab.id, ...baseWsA.groups[0]!.tabIds] }],
      tabs: [futureTab, ...baseWsA.tabs]
    }
    const wsB: PublishedWorkspaceLayout = {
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

    const lastSeenWriter = new RemoteServerLastSeenStore(200)
    lastSeenWriter.initialize(dir)
    await lastSeenWriter.ready()
    lastSeenWriter.update(ENV_ID, { [WS_A]: wsAWithUnknown, [WS_B]: wsB })
    lastSeenWriter.dispose()

    const overlayWriter = new RemoteServerDesktopOverlayStore(200)
    overlayWriter.initialize(dir)
    await overlayWriter.ready()
    expect(
      overlayWriter.applyPatch(ENV_ID, MAIN_WINDOW_KEY, {
        draftsSet: {
          [pureClientDraftTabKey(WS_B, '/srv/ws-b/notes.md')]: {
            filePath: '/srv/ws-b/notes.md',
            relativePath: 'notes.md',
            worktreeId: WS_B,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'unsaved draft in workspace B must survive',
            lastKnownDiskSignature: 'sig-b'
          }
        }
      })
    ).toBe(true)
    overlayWriter.dispose()

    const rawLastSeenBefore = readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')
    const rawOverlayBefore = readFileSync(
      join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME),
      'utf8'
    )

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handBacks: WorkspaceSessionState[] = []
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir, {
      onHandBackToStore: (_hostId, session) => handBacks.push(session)
    })
    await partitions.ready()

    // Downgrade (and repeated downgrade status events) skip incomplete handback without deleting disk files.
    partitions.onPureClientDowngraded(ENV_ID)
    partitions.onPureClientDowngraded(ENV_ID)
    expect(handBacks).toHaveLength(0)
    expect(partitions.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    partitions.dispose()

    expect(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')).toBe(
      rawLastSeenBefore
    )
    expect(
      JSON.parse(readFileSync(join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')).servers[
        ENV_ID
      ].byWindow
    ).toEqual(JSON.parse(rawOverlayBefore).servers[ENV_ID].byWindow)

    // After restart, workspace B's unsaved draft and raw last-seen data survive intact.
    const restarted = new RemoteServerPureClientPartitions()
    restarted.initialize(dir)
    await restarted.ready()
    const restored = restarted.readLastSeenSession(HOST_ID)
    expect(restored?.openFilesByWorktree?.[WS_B]?.[0]).toMatchObject({
      filePath: '/srv/ws-b/notes.md',
      dirtyDraftContent: 'unsaved draft in workspace B must survive',
      lastKnownDiskSignature: 'sig-b',
      runtimeEnvironmentId: ENV_ID
    })
    expect(restored?.tabsByWorktree[WS_A]).toHaveLength(1)
    expect(warnSpy).toHaveBeenCalled()
    restarted.dispose()
  })

  it('skips only an unprojectable workspace in last-seen, logs once, and keeps healthy workspaces', () => {
    const wsHealthy = 'repo-r::/srv/ws-healthy'
    const wsCorrupt = 'repo-r::/srv/ws-corrupt'
    const healthy = makePublishedWorkspace(wsHealthy, 'Healthy Shell')
    const corrupt = {
      ...makePublishedWorkspace(wsCorrupt, 'Corrupt Shell'),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating corrupt persisted group entry.
      groups: [null as unknown as PublishedWorkspaceLayout['groups'][number]]
    }

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = projectLastSeenWorkspaceSession(ENV_ID, {
      [wsCorrupt]: corrupt,
      [wsHealthy]: healthy
    })
    expect(first.tabsByWorktree[wsHealthy]).toHaveLength(1)
    expect(first.tabsByWorktree[wsCorrupt]).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledTimes(1)

    projectLastSeenWorkspaceSession(ENV_ID, {
      [wsCorrupt]: corrupt,
      [wsHealthy]: healthy
    })
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })

  it('tolerates unknown tab kinds in RemoteServerLayoutCache desktopLayout, id lookups, and split-window fanout', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const futureTab = unknownTab('tab-future-cache')
    const wsMixed: PublishedWorkspaceLayout = {
      worktreeId: WS_A,
      groups: [
        { id: 'g-1', tabIds: [futureTab.id, 'tab-1'] },
        { id: 'g-2', tabIds: ['tab-2'] }
      ],
      tabs: [
        futureTab,
        {
          id: 'tab-1',
          kind: 'terminal',
          entityId: 'tab-1',
          executionHostId: 'local',
          createdAt: 1,
          customTitle: 'Shell 1',
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [{ leafId: LEAF_1, ptyId: 'pty-1', terminalHandle: 'h-1' }]
          }
        },
        {
          id: 'tab-2',
          kind: 'terminal',
          entityId: 'tab-2',
          executionHostId: 'local',
          createdAt: 2,
          customTitle: 'Shell 2',
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_2 },
            panes: [{ leafId: LEAF_2, ptyId: 'pty-2', terminalHandle: 'h-2' }]
          }
        }
      ],
      editorFiles: [],
      browserTabs: []
    }

    const cache = new RemoteServerLayoutCache(ENV_ID)
    cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-future',
      seq: 1,
      workspaces: [{ key: WS_A, layout: wsMixed }]
    })

    // Raw cache preserves the unknown-kind tab untouched.
    expect(cache.get(WS_A)?.tabs.map((tab) => tab.id)).toEqual([futureTab.id, 'tab-1', 'tab-2'])

    // Desktop translation drops unknown-kind tab and keeps id mappings 1-to-1 for known tabs.
    const desktop = cache.desktopLayout(WS_A)
    expect(desktop?.published.tabs.map((tab) => tab.id)).toEqual([
      toWebTerminalSurfaceTabId('tab-1'),
      toWebTerminalSurfaceTabId('tab-2')
    ])
    expect(desktop?.published.groups).toEqual([
      { id: 'g-1', tabIds: [toWebTerminalSurfaceTabId('tab-1')] },
      { id: 'g-2', tabIds: [toWebTerminalSurfaceTabId('tab-2')] }
    ])
    expect(cache.serverTabId(WS_A, toWebTerminalSurfaceTabId('tab-1'))).toBe('tab-1')
    expect(cache.serverTabId(WS_A, toWebTerminalSurfaceTabId('tab-2'))).toBe('tab-2')
    expect(cache.desktopTabId(WS_A, 'tab-1')).toBe(toWebTerminalSurfaceTabId('tab-1'))
    expect(cache.desktopTabId(WS_A, 'tab-2')).toBe(toWebTerminalSurfaceTabId('tab-2'))
    expect(warnSpy).toHaveBeenCalledTimes(1)

    // Split-window fanout (projectLayoutGroups) does not throw on unknown tab kinds in a shared group.
    const frames: WorkspaceLayoutStreamFrame[] = []
    const manager = new RemoteServerLayoutManager((windowKey) =>
      windowKey === MAIN_WINDOW_KEY
        ? { kind: 'groups', groupIds: new Set(['g-1']) }
        : { kind: 'groups', groupIds: new Set(['g-2']) }
    )
    const status = {
      environmentId: ENV_ID,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified' as const,
      transport: 'ready' as const,
      status: {
        runtimeId: 'rt-1',
        rendererGraphEpoch: 0,
        graphStatus: 'ready' as const,
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
      }
    }
    const upstream: { send: ((frame: unknown) => void) | null } = { send: null }
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [status],
      getStatus: () => status,
      subscribeLayout: async (_envId, callbacks) => {
        upstream.send = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-1' }
          })
        return {
          close: () => {
            upstream.send = null
          }
        }
      },
      applyLayout: async () => null
    })
    const sub = manager.subscribeForWindow({
      subscriptionId: 'sub-main',
      environmentId: ENV_ID,
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => frames.push(frame)
    })
    upstream.send?.({
      type: 'snapshot',
      epoch: 'ep-future',
      seq: 1,
      workspaces: [{ key: WS_A, layout: wsMixed }]
    })
    expect(frames.some((frame) => frame.type === 'snapshot')).toBe(true)
    sub.unsubscribe()
    detach()
    manager.dispose()
  })

  it('drops unbacked desktop-only browser tabs from last-seen projection while keeping overlay-backed and server tabs', () => {
    const base = makePublishedWorkspace(WS_A, 'With Desktop Only')
    const clientHost = { browserHostClientId: 'host-a', desktopOnly: true as const, savedAt: 4 }
    const brTabs = ['br-server', 'br-backed', 'br-split-stale'] as const
    const layout: PublishedWorkspaceLayout = {
      ...base,
      groups: [
        { id: 'g-1', tabIds: ['tab-term-1', 'tab-br-server', 'tab-br-backed'] },
        { id: 'g-stale-split', tabIds: ['tab-br-split-stale'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g-1' },
        second: { type: 'leaf', groupId: 'g-stale-split' }
      },
      tabs: [
        ...base.tabs,
        ...brTabs.map((entityId, i) => ({
          id: `tab-${entityId}`,
          kind: 'browser' as const,
          entityId,
          executionHostId: 'local' as const,
          createdAt: i + 3,
          customTitle: null,
          color: null
        }))
      ],
      browserTabs: brTabs.map((id, i) => ({
        id,
        sessionProfileId: null,
        pageIds: [`p-${id}`],
        createdAt: i + 3,
        ...(id === 'br-server' ? {} : { clientHost })
      }))
    }
    const projected = projectLastSeenWorkspaceSession(
      ENV_ID,
      { [WS_A]: layout },
      {
        browserPagesByWorkspace: {
          'br-backed': [
            {
              id: 'p-br-backed',
              workspaceId: 'br-backed',
              worktreeId: WS_A,
              url: 'about:blank',
              title: 'report.html',
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: 4,
              browserRuntimeEnvironmentId: null,
              docLocation: {
                kind: 'workspace-doc',
                worktreeId: WS_A,
                filePath: '/srv/ws-a/report.html'
              }
            }
          ]
        }
      }
    )
    expect(projected.browserTabsByWorktree?.[WS_A]?.map((tab) => tab.id)).toEqual([
      'br-server',
      'br-backed'
    ])
    expect(projected.browserPagesByWorkspace?.['br-split-stale']).toBeUndefined()
    expect(projected.tabGroups?.[WS_A]?.map((group) => group.id)).toEqual(['g-1'])
    expect(projected.tabGroupLayouts?.[WS_A]).toEqual({ type: 'leaf', groupId: 'g-1' })
  })
})
