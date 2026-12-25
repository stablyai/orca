import { ipcMain } from 'electron'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  workspaceIdentityOf,
  type WindowOwnershipPayload,
  type WindowOwnershipSnapshot
} from '../../../shared/window-ownership/window-claims'
import type { PersistedOwnershipWindowRecord } from '../../../shared/window-ownership/window-claim-restore'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { editorFileKey } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { Store } from '../../persistence/loading-store/store'
import type { ProfileStateAuthority } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { registerProjectGroupHandlers } from '../../ipc/repos/project-group-handlers'
import { WorkspaceLayoutStream } from '../terminal/surface/workspace-layout-stream'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import { WindowOwnershipService } from './window-ownership'

const { ipcHandlers, notifyReposChangedMock } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  notifyReposChangedMock: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    }
  }
}))

vi.mock('../../ipc/repos/repos-changed-notification', () => ({
  notifyReposChanged: (...args: unknown[]) => notifyReposChangedMock(...args)
}))

const FOLDER_ID = '11111111-2222-4333-8444-555555555555'
const OLD_FOLDER_KEY = folderWorkspaceKey(FOLDER_ID)
const REMOTE_HOST = 'runtime:paired-box' as const
const CHAT_GROUP_ID = 'e63bd73f-61a2-545a-b94c-14a540e3dbf0'
const EDITOR_GROUP_ID = '05675e9e-6bd7-4320-a7c9-48c74fd6fd1d'
const CHAT_TAB_ID = 'structured-agent-session-session-agy-local'
const EDITOR_TAB_ID = '453d8467-c38f-4a22-8f83-79e19d344e3c'
const DIRTY_DRAFT = 'UNSAVED-90253 baseline\n'

function makeFolderFixture(
  groupId: string,
  name: string,
  parentPath: string,
  folderId: string,
  folderName: string,
  order: number
) {
  return {
    group: {
      id: groupId,
      name,
      parentPath,
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: order,
      isCollapsed: false,
      color: null,
      createdAt: order,
      updatedAt: order,
      ...(order === 1 ? { hookSettings: { scripts: { setup: 'echo fixture' } } } : {}),
      executionHostId: LOCAL_EXECUTION_HOST_ID
    },
    folder: {
      id: folderId,
      projectGroupId: groupId,
      name: folderName,
      folderPath: parentPath,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: order,
      createdAt: order,
      updatedAt: order,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
  }
}

function createUpgradableStore(
  dir: string,
  extra?: { siblingFolderId?: string }
): {
  store: Store
  rootDir: string
  notesPath: string
} {
  const rootDir = join(dir, 'Root')
  const apiDir = join(rootDir, 'api')
  const notesPath = join(rootDir, 'notes.txt')
  const primary = makeFolderFixture('grp-twin', 'Local Twin', rootDir, FOLDER_ID, 'Local chat', 1)
  const sibling = extra?.siblingFolderId
    ? makeFolderFixture(
        'grp-other',
        'Other Folder',
        join(dir, 'Other'),
        extra.siblingFolderId,
        'Sibling',
        2
      )
    : null
  const initialState = {
    repos: [
      {
        id: 'repo-local',
        path: apiDir,
        displayName: 'api',
        badgeColor: '#6366f1',
        addedAt: 1,
        kind: 'git',
        projectGroupId: 'grp-twin',
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    ],
    projectGroups: sibling ? [primary.group, sibling.group] : [primary.group],
    folderWorkspaces: sibling ? [primary.folder, sibling.folder] : [primary.folder],
    workspaceSession: {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [OLD_FOLDER_KEY]: [
          {
            filePath: notesPath,
            relativePath: 'notes.txt',
            language: 'plaintext',
            runtimeEnvironmentId: null,
            worktreeId: OLD_FOLDER_KEY,
            dirtyDraftContent: DIRTY_DRAFT,
            lastKnownDiskSignature: 'sig-1'
          }
        ]
      },
      activeFileIdByWorktree: {
        [OLD_FOLDER_KEY]: notesPath
      },
      activeTabTypeByWorktree: {
        [OLD_FOLDER_KEY]: 'agent-session'
      },
      unifiedTabs: {
        [OLD_FOLDER_KEY]: [
          {
            id: CHAT_TAB_ID,
            entityId: 'session-agy-local',
            groupId: CHAT_GROUP_ID,
            worktreeId: OLD_FOLDER_KEY,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            contentType: 'agent-session',
            label: 'Antigravity Chat',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            agentSessionAgent: 'antigravity'
          },
          {
            id: EDITOR_TAB_ID,
            entityId: notesPath,
            groupId: EDITOR_GROUP_ID,
            worktreeId: OLD_FOLDER_KEY,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            contentType: 'editor',
            label: 'notes.txt',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      tabGroups: {
        [OLD_FOLDER_KEY]: [
          {
            id: CHAT_GROUP_ID,
            worktreeId: OLD_FOLDER_KEY,
            activeTabId: CHAT_TAB_ID,
            tabOrder: [CHAT_TAB_ID],
            recentTabIds: []
          },
          {
            id: EDITOR_GROUP_ID,
            worktreeId: OLD_FOLDER_KEY,
            activeTabId: EDITOR_TAB_ID,
            tabOrder: [EDITOR_TAB_ID],
            recentTabIds: [EDITOR_TAB_ID]
          }
        ]
      },
      tabGroupLayouts: {
        [OLD_FOLDER_KEY]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: CHAT_GROUP_ID },
          second: { type: 'leaf', groupId: EDITOR_GROUP_ID },
          ratio: 0.5
        }
      },
      activeGroupIdByWorktree: {
        [OLD_FOLDER_KEY]: CHAT_GROUP_ID
      },
      lastVisitedAtByWorktreeId: {
        [`${LOCAL_EXECUTION_HOST_ID}|${OLD_FOLDER_KEY}`]: 10
      }
    }
  }
  const authority: ProfileStateAuthority = {
    readSerializedState: () => JSON.stringify(initialState),
    writeSerializedState: () => {}
  }
  const store = new Store({
    dataFile: join(dir, 'orca-state.json'),
    profileStateAuthority: authority,
    skipLayoutOwnerLoadRepairs: true
  })
  return { store, rootDir, notesPath }
}

function createWindowLayoutTracker(
  stream: WorkspaceLayoutStream,
  ownership: WindowOwnershipService
) {
  const layoutsByWindow = new Map<string, Map<string, PublishedWorkspaceLayout>>()
  const unsubs: (() => void)[] = []
  const subscribeWindow = (windowKey: string) => {
    const shown = new Map<string, PublishedWorkspaceLayout>()
    layoutsByWindow.set(windowKey, shown)
    const applyEvent = (event: WorkspaceLayoutStreamEvent) => {
      if (event.type !== 'records') {
        return
      }
      for (const change of event.workspaces) {
        if (change.change === 'removed') {
          shown.delete(change.key)
        } else if (change.change === 'layout') {
          shown.set(change.key, change.layout)
        }
      }
    }
    const sub = stream.subscribeForWindow({
      windowKey,
      shareOf: (key) =>
        ownership.shareOf(windowKey, workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key)),
      onEvent: applyEvent
    })
    for (const entry of sub.snapshot) {
      shown.set(entry.key, entry.layout)
    }
    unsubs.push(sub.unsubscribe)
  }
  return {
    subscribeWindow,
    shownOf: (windowKey: string) => layoutsByWindow.get(windowKey)!,
    dispose: () => {
      for (const unsub of unsubs) {
        unsub()
      }
    }
  }
}

function wireOwnershipWithStore(store: Store, stream: WorkspaceLayoutStream) {
  const persisted = new Map<string, { payload: WindowOwnershipPayload; parentWindowKey?: string }>()
  const broadcasts: WindowOwnershipSnapshot[] = []
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const ownership = new WindowOwnershipService({
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: (req) => {
        live.add(req.windowKey)
        return true
      },
      waitUntilReady: async (key) => live.has(key),
      destroyWindow: (key) => void live.delete(key),
      closeWindow: (key) => void live.delete(key),
      focusWindow: () => true,
      requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: (snapshot) => {
        broadcasts.push(snapshot)
      },
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    persistence: {
      setWindowPayload: (windowKey, payload, options) => {
        persisted.set(windowKey, {
          payload,
          ...(options?.parentWindowKey !== undefined
            ? { parentWindowKey: options.parentWindowKey }
            : {})
        })
      },
      clearWindowPayload: (windowKey) => {
        persisted.delete(windowKey)
      }
    },
    layout: {
      publishOwnerChange: (workspaces) => stream.publishOwnerChange(workspaces),
      readWorkspace: (ws) => {
        if (!ws.startsWith(`${LOCAL_EXECUTION_HOST_ID}|`)) {
          return undefined
        }
        const key = ws.slice(ws.indexOf('|') + 1)
        return stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[key]
      },
      hasLayoutPartition: (ws) => ws.startsWith(`${LOCAL_EXECUTION_HOST_ID}|`)
    },
    catalog: createRuntimeWindowOwnershipCatalog({
      getStore: () => store,
      getWorkspaceRows: () => null,
      getPairedServerRows: () => null,
      getCachedResolvedWorktrees: () => undefined,
      getOwnInstallationId: () => undefined
    })
  })
  return { ownership, persisted, broadcasts, live }
}

function makeSeedRecords(
  wsKey: string,
  tabKey: string,
  extra: readonly PersistedOwnershipWindowRecord[] = []
): PersistedOwnershipWindowRecord[] {
  return [
    {
      windowKey: wsKey,
      kind: 'workspace',
      payload: {
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY }
        ],
        view: {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY },
          activeRepoId: null
        }
      }
    },
    {
      windowKey: tabKey,
      kind: 'tab',
      parentWindowKey: wsKey,
      payload: {
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [
          {
            kind: 'group',
            hostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKey: OLD_FOLDER_KEY,
            groupId: EDITOR_GROUP_ID,
            returnTo: { groupId: CHAT_GROUP_ID, beforeTabId: null }
          }
        ],
        view: {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY },
          activeRepoId: null,
          split: {
            activeGroupId: EDITOR_GROUP_ID,
            activeTabId: EDITOR_TAB_ID,
            activeTabType: 'editor',
            activeFileId: null,
            activeBrowserTabId: null
          }
        }
      }
    },
    ...extra
  ]
}

function makeWorkspaceRecord(
  windowKey: string,
  hostId: typeof LOCAL_EXECUTION_HOST_ID | typeof REMOTE_HOST,
  workspaceKeys: readonly string[],
  activeWorkspace: {
    hostId: typeof LOCAL_EXECUTION_HOST_ID | typeof REMOTE_HOST
    workspaceKey: string
  } | null = {
    hostId,
    workspaceKey: workspaceKeys[0]!
  }
): PersistedOwnershipWindowRecord {
  return {
    windowKey,
    kind: 'workspace',
    payload: {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: workspaceKeys.map((workspaceKey) => ({ kind: 'workspace', hostId, workspaceKey })),
      view: { activeWorkspace, activeRepoId: null }
    }
  }
}

function createHarness(store: Store) {
  const stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    liveTitle: () => null
  })
  return { stream, ...wireOwnershipWithStore(store, stream) }
}

function registerUpgradeHandler(store: Store, ownership: WindowOwnershipService) {
  const fakeRuntime: Parameters<typeof registerProjectGroupHandlers>[2] = {
    checkProjectGroupHooks: vi.fn(),
    assertNoLiveChildWorker: vi.fn(),
    migrateClientSessionTabSelections: vi.fn(),
    workspaceChatRecords: {
      assertWritable: vi.fn().mockResolvedValue(undefined),
      rekeyMigrated: vi.fn().mockResolvedValue({ incomplete: false })
    },
    invalidateResolvedWorktreeCache: vi.fn(),
    invalidateWorktreeScanCacheForRepo: vi.fn(),
    windowOwnership: ownership
  }
  type MainWindowArg = Parameters<typeof registerProjectGroupHandlers>[0]
  const mockMainWindow = {
    isDestroyed: () => false,
    webContents: { id: 1, isDestroyed: () => false, send: vi.fn() }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double providing only isDestroyed and webContents.send used by project-group-handlers.
  const mainWindow = mockMainWindow as unknown as MainWindowArg
  registerProjectGroupHandlers(mainWindow, store, fakeRuntime, ipcMain)
  return ipcHandlers.get('projectGroups:upgradeToMultiRepoProject')!
}

describe('multi-repo project upgrade window ownership migration', () => {
  const dirs: string[] = []
  const stores: Store[] = []
  afterEach(async () => {
    ipcHandlers.clear()
    notifyReposChangedMock.mockReset()
    await Promise.all(stores.splice(0).map((s) => s.freezeWritesAsync()))
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps popped-out workspace and tab windows showing their content live, isolates host twins, and reopens both on restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-upgrade-ownership-'))
    dirs.push(dir)
    const { store, notesPath } = createUpgradableStore(dir)
    stores.push(store)
    const { stream, ownership, persisted, broadcasts, live } = createHarness(store)

    const wsWin = 'win-workspace'
    const tabWin = 'win-tab'
    const remoteWsWin = 'win-remote-workspace'
    const remoteTabWin = 'win-remote-tab'
    const remoteGroupId = 'remote-group-1'
    live.add(wsWin)
    live.add(tabWin)
    live.add(remoteWsWin)
    live.add(remoteTabWin)

    await ownership.beginRestore(
      Promise.resolve(
        makeSeedRecords(wsWin, tabWin, [
          makeWorkspaceRecord(remoteWsWin, REMOTE_HOST, [OLD_FOLDER_KEY]),
          {
            windowKey: remoteTabWin,
            kind: 'tab',
            parentWindowKey: remoteWsWin,
            payload: {
              v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
              claims: [
                {
                  kind: 'group',
                  hostId: REMOTE_HOST,
                  workspaceKey: OLD_FOLDER_KEY,
                  groupId: remoteGroupId
                }
              ],
              view: {
                activeWorkspace: { hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY },
                activeRepoId: null
              }
            }
          }
        ])
      )
    )
    await ownership.finishRestore(new Set(live))

    const tracker = createWindowLayoutTracker(stream, ownership)
    tracker.subscribeWindow(MAIN_WINDOW_KEY)
    tracker.subscribeWindow(wsWin)
    tracker.subscribeWindow(tabWin)

    // Pre-condition: workspace window draws chat, tab window draws dirty editor, main draws neither.
    const notesKey = editorFileKey({ filePath: notesPath, runtimeEnvironmentId: null })
    expect(tracker.shownOf(MAIN_WINDOW_KEY).has(OLD_FOLDER_KEY)).toBe(false)
    expect(
      tracker
        .shownOf(wsWin)
        .get(OLD_FOLDER_KEY)
        ?.tabs.map((t) => t.id)
    ).toEqual([CHAT_TAB_ID])
    expect(
      tracker
        .shownOf(tabWin)
        .get(OLD_FOLDER_KEY)
        ?.tabs.map((t) => t.id)
    ).toEqual([EDITOR_TAB_ID])
    expect(
      tracker.shownOf(tabWin).get(OLD_FOLDER_KEY)?.editorDrafts?.[notesKey]?.dirtyDraftContent
    ).toBe(DIRTY_DRAFT)

    // Bind a local PTY and a paired-host PTY to the same bare folder key.
    const oldLocalWs = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)
    const remoteWs = workspaceIdentityOf(REMOTE_HOST, OLD_FOLDER_KEY)
    ownership.bindPty('pty-local', oldLocalWs, CHAT_TAB_ID)
    ownership.bindPty('pty-remote', remoteWs)

    let snapshotAtReposChanged: WindowOwnershipSnapshot | null = null
    notifyReposChangedMock.mockImplementation(() => {
      snapshotAtReposChanged = ownership.claimsSnapshot()
    })

    const upgradeHandler = registerUpgradeHandler(store, ownership)
    broadcasts.length = 0

    const rawUpgradeResult = await upgradeHandler({}, { groupId: 'grp-twin' })
    expect(rawUpgradeResult).toMatchObject({ upgraded: true })
    const migratedPairs =
      rawUpgradeResult &&
      typeof rawUpgradeResult === 'object' &&
      'migratedWorktreeIds' in rawUpgradeResult &&
      Array.isArray(rawUpgradeResult.migratedWorktreeIds)
        ? rawUpgradeResult.migratedWorktreeIds
        : []
    const newKey: string | undefined =
      Array.isArray(migratedPairs[0]) && typeof migratedPairs[0][1] === 'string'
        ? migratedPairs[0][1]
        : undefined
    expect(newKey).toBeTruthy()
    const newLocalWs = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, newKey!)

    // Ownership remap MUST happen before publishing the refreshed catalog (repos:changed).
    expect(snapshotAtReposChanged).not.toBeNull()
    expect(snapshotAtReposChanged!.ownerByWorkspace[newLocalWs]).toBe(wsWin)
    expect(snapshotAtReposChanged!.ownerByWorkspace[oldLocalWs]).toBeUndefined()

    // Live claims, owner index, split index, views, and PTY binding are remapped for local only.
    const snap = ownership.claimsSnapshot()
    expect(snap.ownerByWorkspace[newLocalWs]).toBe(wsWin)
    expect(snap.ownerByWorkspace[oldLocalWs]).toBeUndefined()
    expect(snap.splitByWorkspace?.[newLocalWs]).toEqual([
      { windowKey: tabWin, tabIds: [EDITOR_TAB_ID] }
    ])
    expect(snap.splitByWorkspace?.[oldLocalWs]).toBeUndefined()
    expect(ownership.getWindowView(wsWin).activeWorkspace).toEqual({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: newKey
    })
    expect(ownership.getWindowView(tabWin).activeWorkspace).toEqual({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: newKey
    })
    expect(ownership.getWindowView(tabWin).split?.activeGroupId).toBe(EDITOR_GROUP_ID)
    expect(ownership.getWindowView(tabWin).split?.activeTabId).toBe(EDITOR_TAB_ID)
    expect(ownership.workspaceOfPty('pty-local')).toBe(newLocalWs)

    // Host twins on the paired host are untouched.
    expect(snap.ownerByWorkspace[remoteWs]).toBe(remoteWsWin)
    expect(snap.claims.find((c) => c.windowKey === remoteWsWin)?.claims).toEqual([
      { kind: 'workspace', hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY }
    ])
    expect(snap.claims.find((c) => c.windowKey === remoteTabWin)?.claims).toEqual([
      {
        kind: 'group',
        hostId: REMOTE_HOST,
        workspaceKey: OLD_FOLDER_KEY,
        groupId: remoteGroupId
      }
    ])
    expect(ownership.getWindowView(remoteWsWin).activeWorkspace).toEqual({
      hostId: REMOTE_HOST,
      workspaceKey: OLD_FOLDER_KEY
    })
    expect(ownership.workspaceOfPty('pty-remote')).toBe(remoteWs)

    // Broadcast notified renderers and persisted payloads updated with window & group identity preserved.
    expect(broadcasts.length).toBeGreaterThan(0)
    expect(persisted.get(wsWin)?.payload.claims).toEqual([
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: newKey }
    ])
    expect(persisted.get(wsWin)?.payload.view.activeWorkspace).toEqual({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: newKey
    })
    expect(persisted.get(tabWin)?.parentWindowKey).toBe(wsWin)
    expect(persisted.get(tabWin)?.payload.claims).toEqual([
      {
        kind: 'group',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: newKey,
        groupId: EDITOR_GROUP_ID,
        returnTo: { groupId: CHAT_GROUP_ID, beforeTabId: null }
      }
    ])
    expect(persisted.get(tabWin)?.payload.view.activeWorkspace).toEqual({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: newKey
    })
    expect(persisted.get(tabWin)?.payload.view.split?.activeTabId).toBe(EDITOR_TAB_ID)

    // Live layout frames: main never gets the converted tabs; wsWin keeps chat; tabWin keeps dirty editor.
    expect(tracker.shownOf(MAIN_WINDOW_KEY).has(newKey!)).toBe(false)
    expect(tracker.shownOf(wsWin).has(OLD_FOLDER_KEY)).toBe(false)
    expect(
      tracker
        .shownOf(wsWin)
        .get(newKey!)
        ?.tabs.map((t) => t.id)
    ).toEqual([CHAT_TAB_ID])
    expect(tracker.shownOf(tabWin).has(OLD_FOLDER_KEY)).toBe(false)
    expect(
      tracker
        .shownOf(tabWin)
        .get(newKey!)
        ?.tabs.map((t) => t.id)
    ).toEqual([EDITOR_TAB_ID])
    expect(tracker.shownOf(tabWin).get(newKey!)?.editorDrafts?.[notesKey]?.dirtyDraftContent).toBe(
      DIRTY_DRAFT
    )

    tracker.dispose()

    // Restart after conversion reopens both local windows (and preserves remote twins) with the same tabs.
    const restarted = createHarness(store)
    const persistedRecords: PersistedOwnershipWindowRecord[] = [
      {
        windowKey: wsWin,
        kind: 'workspace',
        payload: persisted.get(wsWin)!.payload
      },
      {
        windowKey: tabWin,
        kind: 'tab',
        parentWindowKey: persisted.get(tabWin)!.parentWindowKey,
        payload: persisted.get(tabWin)!.payload
      }
    ]
    const pruned = await restarted.ownership.beginRestore(Promise.resolve(persistedRecords))
    expect(pruned.prunedWindowKeys).toEqual([])
    expect(pruned.restorable.map((r) => r.windowKey)).toEqual([wsWin, tabWin])
    restarted.live.add(wsWin)
    restarted.live.add(tabWin)
    await restarted.ownership.finishRestore(new Set([MAIN_WINDOW_KEY, wsWin, tabWin]))

    const restartTracker = createWindowLayoutTracker(restarted.stream, restarted.ownership)
    restartTracker.subscribeWindow(MAIN_WINDOW_KEY)
    restartTracker.subscribeWindow(wsWin)
    restartTracker.subscribeWindow(tabWin)
    expect(restartTracker.shownOf(MAIN_WINDOW_KEY).has(newKey!)).toBe(false)
    expect(
      restartTracker
        .shownOf(wsWin)
        .get(newKey!)
        ?.tabs.map((t) => t.id)
    ).toEqual([CHAT_TAB_ID])
    expect(
      restartTracker
        .shownOf(tabWin)
        .get(newKey!)
        ?.tabs.map((t) => t.id)
    ).toEqual([EDITOR_TAB_ID])
    expect(
      restartTracker.shownOf(tabWin).get(newKey!)?.editorDrafts?.[notesKey]?.dirtyDraftContent
    ).toBe(DIRTY_DRAFT)
    restartTracker.dispose()
  })

  it('heals already-persisted stale local claims on restore via priorWorktreeIds without remapping paired-host twins', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-upgrade-heal-'))
    dirs.push(dir)
    const { store } = createUpgradableStore(dir)
    stores.push(store)
    const upgraded = store.upgradeProjectGroupToMultiRepoProject({ groupId: 'grp-twin' })
    expect(upgraded.upgraded).toBe(true)
    const newKey = upgraded.migratedWorktreeIds![0]![1]!

    const { ownership, live } = createHarness(store)

    const wsWin = 'stale-ws'
    const tabWin = 'stale-tab'
    const remoteWsWin = 'remote-ws'
    const staleRecords: PersistedOwnershipWindowRecord[] = [
      makeWorkspaceRecord(wsWin, LOCAL_EXECUTION_HOST_ID, [OLD_FOLDER_KEY], null),
      {
        windowKey: tabWin,
        kind: 'tab',
        parentWindowKey: wsWin,
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: OLD_FOLDER_KEY,
              groupId: EDITOR_GROUP_ID,
              returnTo: { groupId: CHAT_GROUP_ID, beforeTabId: null }
            }
          ],
          view: {
            activeWorkspace: null,
            activeRepoId: null,
            split: {
              activeGroupId: EDITOR_GROUP_ID,
              activeTabId: EDITOR_TAB_ID,
              activeTabType: null,
              activeFileId: null,
              activeBrowserTabId: null
            }
          }
        }
      },
      makeWorkspaceRecord(remoteWsWin, REMOTE_HOST, [OLD_FOLDER_KEY])
    ]

    const pruned = await ownership.beginRestore(Promise.resolve(staleRecords))
    expect(pruned.prunedWindowKeys).toEqual([])
    expect(pruned.restorable.map((r) => r.windowKey)).toEqual([wsWin, remoteWsWin, tabWin])

    const restoredWs = pruned.restorable.find((r) => r.windowKey === wsWin)!
    const restoredTab = pruned.restorable.find((r) => r.windowKey === tabWin)!
    const restoredRemote = pruned.restorable.find((r) => r.windowKey === remoteWsWin)!

    expect(restoredWs.payload.claims).toEqual([
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: newKey }
    ])
    expect(restoredWs.payload.view.activeWorkspace).toEqual({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: newKey
    })
    expect(restoredTab.parentWindowKey).toBe(wsWin)
    expect(restoredTab.payload.claims).toEqual([
      {
        kind: 'group',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: newKey,
        groupId: EDITOR_GROUP_ID,
        returnTo: { groupId: CHAT_GROUP_ID, beforeTabId: null }
      }
    ])
    expect(restoredTab.payload.view.activeWorkspace).toEqual({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: newKey
    })
    expect(restoredTab.payload.view.split?.activeTabId).toBe(EDITOR_TAB_ID)

    // Remote host twin with the same bare folder id is NOT remapped.
    expect(restoredRemote.payload.claims).toEqual([
      { kind: 'workspace', hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY }
    ])
    expect(restoredRemote.payload.view.activeWorkspace).toEqual({
      hostId: REMOTE_HOST,
      workspaceKey: OLD_FOLDER_KEY
    })

    live.add(wsWin)
    live.add(tabWin)
    live.add(remoteWsWin)
    await ownership.finishRestore(new Set(live))
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, newKey))).toBe(wsWin)
    expect(
      ownership.groups.ownerOfGroup(
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, newKey),
        EDITOR_GROUP_ID
      )
    ).toBe(tabWin)
    expect(ownership.ownerOf(workspaceIdentityOf(REMOTE_HOST, OLD_FOLDER_KEY))).toBe(remoteWsWin)
  })

  it('delivers migratedLocalWorktreeIds on the synchronous ownership broadcast while profile flush is held with a second claimed workspace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-upgrade-held-flush-'))
    dirs.push(dir)
    const siblingFolderId = '22222222-3333-4444-8555-666666666666'
    const siblingFolderKey = folderWorkspaceKey(siblingFolderId)
    const { store, rootDir } = createUpgradableStore(dir, { siblingFolderId })
    stores.push(store)

    const { ownership, broadcasts, live } = createHarness(store)

    const wsWin = 'win-two-claims'
    live.add(wsWin)
    await ownership.beginRestore(
      Promise.resolve([
        makeWorkspaceRecord(wsWin, LOCAL_EXECUTION_HOST_ID, [OLD_FOLDER_KEY, siblingFolderKey])
      ])
    )
    await ownership.finishRestore(new Set(live))

    let releaseFlush!: () => void
    const flushHold = new Promise<void>((resolve) => {
      releaseFlush = resolve
    })
    let flushEntered!: () => void
    const flushStarted = new Promise<void>((resolve) => {
      flushEntered = resolve
    })
    const flushSpy = vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async () => {
      flushEntered()
      await flushHold
    })

    const upgradeHandler = registerUpgradeHandler(store, ownership)
    broadcasts.length = 0

    const upgradePromise = upgradeHandler({}, { groupId: 'grp-twin' })
    await flushStarted

    // While profile flush is still held, catalog refresh (repos:changed) has NOT fired yet,
    // but the ownership broadcast has already delivered the remapped claims AND migratedLocalWorktreeIds.
    expect(notifyReposChangedMock).not.toHaveBeenCalled()
    expect(broadcasts).toHaveLength(1)
    const transition = broadcasts[0]!
    const migrated = transition.migratedLocalWorktreeIds
    expect(migrated).toBeDefined()
    expect(migrated).toHaveLength(1)
    const [oldKey, newKey] = migrated![0]!
    expect(oldKey).toBe(OLD_FOLDER_KEY)
    expect(newKey).toContain(rootDir)

    const newLocalWs = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, newKey)
    const siblingLocalWs = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, siblingFolderKey)
    expect(transition.ownerByWorkspace[newLocalWs]).toBe(wsWin)
    expect(transition.ownerByWorkspace[siblingLocalWs]).toBe(wsWin)
    expect(transition.claims.find((entry) => entry.windowKey === wsWin)?.claims).toEqual([
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: newKey },
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: siblingFolderKey }
    ])
    // Steady-state claimsSnapshot() must NOT carry transient migration pairs.
    expect(ownership.claimsSnapshot().migratedLocalWorktreeIds).toBeUndefined()

    releaseFlush()
    await upgradePromise
    expect(notifyReposChangedMock).toHaveBeenCalledTimes(1)
    flushSpy.mockRestore()
  })
})
