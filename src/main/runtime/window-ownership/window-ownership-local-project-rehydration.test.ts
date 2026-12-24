import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain, type BrowserWindow } from 'electron'

const ipcHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', async (original) => ({
  ...(await original<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      ipcHandlers.set(channel, handler)
  }
}))

import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { BrowserWorkspace } from '../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import { createRendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { registerSessionHandlers } from '../../ipc/session'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../orca-runtime'
import {
  hasFullTrustWindow,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  windowOfSender,
  type AppWindowKind
} from '../../window/app-window-registry'
import type { SessionSenderResolver } from '../../ipc/session-write-trace'

const resolveTestSender: SessionSenderResolver = (ev) => {
  const s = ev?.sender ? windowOfSender(ev.sender) : null
  if (s) {
    return s.trust === 'full' ? { windowKey: s.windowKey, windowKind: s.kind } : null
  }
  return hasFullTrustWindow() ? null : { windowKey: MAIN_WINDOW_KEY }
}
import { WindowOwnershipService } from './window-ownership'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

function registerWindow(kind: AppWindowKind, windowKey: string, webContentsId: number) {
  const win = {
    isDestroyed: () => false,
    isFocused: () => false,
    on: () => win,
    off: () => win,
    once: () => win,
    webContents: {
      id: webContentsId,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      on: () => {},
      off: () => {},
      once: () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double satisfies BrowserWindow fields read by registerAppWindow/windowOfSender.
  registerAppWindow(win as unknown as BrowserWindow, { kind, restore: 'none', windowKey })
  return { sender: win.webContents }
}

function makeUnifiedTab(
  id: string,
  entityId: string,
  worktreeId: string,
  groupId: string,
  contentType: Tab['contentType'],
  label: string
): Tab {
  return {
    id,
    entityId,
    worktreeId,
    groupId,
    contentType,
    label,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 100,
    lastFocusedAt: 100
  }
}

function makeGroup(id: string, worktreeId: string, tabOrder: string[]): TabGroup {
  return {
    id,
    worktreeId,
    activeTabId: tabOrder[0] ?? null,
    tabOrder,
    recentTabIds: []
  }
}

function makeBrowserTab(
  id: string,
  worktreeId: string,
  url: string,
  title: string
): BrowserWorkspace {
  return {
    id,
    worktreeId,
    url,
    title,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 100
  }
}

function makeBrowserPage(
  id: string,
  workspaceId: string,
  worktreeId: string,
  url: string
): PersistedBrowserPage {
  return {
    id,
    workspaceId,
    worktreeId,
    url,
    title: url,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 100
  }
}

describe('local project window move-in and move-back parked state preservation', () => {
  let tempDir: string
  let store: Store

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-local-project-rehydrate-'))
    testState.dir = tempDir
    ipcHandlers.clear()
    resetAppWindowRegistryForTests()
  })

  afterEach(() => {
    closeTestStores()
    resetAppWindowRegistryForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  function invokeIpc(channel: string, event: unknown, ...args: unknown[]): unknown {
    const handler = ipcHandlers.get(channel)
    if (!handler) {
      throw new Error(`Missing IPC handler for ${channel}`)
    }
    return handler(event, ...args)
  }

  async function invokeSessionGet(
    event: unknown,
    hostId: string,
    options?: { readonly workspaceKeys?: readonly string[] }
  ): Promise<WorkspaceSessionState> {
    const result = await invokeIpc('session:get', event, hostId, options)
    if (!result || typeof result !== 'object' || !('tabsByWorktree' in result)) {
      throw new Error('Expected WorkspaceSessionState from session:get')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified object shape returned by session:get handler.
    return result as WorkspaceSessionState
  }

  it('preserves parked localOnlyScrollbackByTabId and sibling saved state when a local project moves to a project window and back to main', async () => {
    const wsRepo1 = 'repo-001::/work/repo-001'
    const wsRepo2Main = 'repo-002::/work/repo-002'
    const wsRepo2Feat1 = 'repo-002::/work/repo-002/feat-0001'
    const wsRepo2Feat2 = 'repo-002::/work/repo-002/feat-0002'
    const allRepo2Workspaces = [wsRepo2Main, wsRepo2Feat1, wsRepo2Feat2]

    const parkedOutput1 = 'parked-feat-1-output\n'.repeat(1000)
    const parkedOutput2 = 'parked-feat-2-output\n'.repeat(1000)
    const sharedBuffer2 = 'shared-ref-buffer-feat-2\n'.repeat(1000)
    const leafR1 = '10000000-0000-4000-8000-000000000001'
    const leafR2Main = '10000000-0000-4000-8000-000000000002'
    const leafF1A = '10000000-0000-4000-8000-000000000003'
    const leafF1B = '10000000-0000-4000-8000-000000000004'
    const leafF1C = '10000000-0000-4000-8000-000000000005'
    const leafF2A = '10000000-0000-4000-8000-000000000006'
    const fileFeat1 = '/work/repo-002/feat-0001/src/index.ts'
    const fileFeat1Md = '/work/repo-002/feat-0001/README.md'
    const bwFeat1 = 'bw-feat-1'

    const makeTerminalTab = (id: string, worktreeId: string) => ({
      id,
      ptyId: null,
      worktreeId,
      title: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 100
    })

    const initialSession: WorkspaceSessionState = {
      activeRepoId: 'repo-001',
      activeWorktreeId: wsRepo1,
      activeTabId: 'tab-r1',
      tabsByWorktree: {
        [wsRepo1]: [makeTerminalTab('tab-r1', wsRepo1)],
        [wsRepo2Main]: [makeTerminalTab('tab-r2-main', wsRepo2Main)],
        [wsRepo2Feat1]: [
          makeTerminalTab('tab-r2-f1', wsRepo2Feat1),
          makeTerminalTab('tab-r2-f1-b', wsRepo2Feat1)
        ],
        [wsRepo2Feat2]: [makeTerminalTab('tab-r2-f2', wsRepo2Feat2)]
      },
      terminalLayoutsByTabId: {
        'tab-r1': {
          root: { type: 'leaf', leafId: leafR1 },
          activeLeafId: leafR1,
          expandedLeafId: null
        },
        'tab-r2-main': {
          root: { type: 'leaf', leafId: leafR2Main },
          activeLeafId: leafR2Main,
          expandedLeafId: null
        },
        'tab-r2-f1': {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: leafF1A },
            second: { type: 'leaf', leafId: leafF1B }
          },
          activeLeafId: leafF1B,
          expandedLeafId: leafF1B
        },
        'tab-r2-f1-b': {
          root: { type: 'leaf', leafId: leafF1C },
          activeLeafId: leafF1C,
          expandedLeafId: null
        },
        'tab-r2-f2': {
          root: { type: 'leaf', leafId: leafF2A },
          activeLeafId: leafF2A,
          expandedLeafId: null,
          buffersByLeafId: { [leafF2A]: sharedBuffer2 }
        }
      },
      localOnlyScrollbackByTabId: {
        'tab-r1': { [leafR1]: 'repo1-parked' },
        'tab-r2-main': { [leafR2Main]: 'repo2-main-parked' },
        'tab-r2-f1': { [leafF1A]: parkedOutput1 },
        'tab-r2-f2': { [leafF2A]: parkedOutput2 }
      },
      openFilesByWorktree: {
        [wsRepo2Feat1]: [
          {
            filePath: fileFeat1,
            relativePath: 'src/index.ts',
            worktreeId: wsRepo2Feat1,
            language: 'typescript',
            dirtyDraftContent: '// unsaved feat-1 draft\n'
          },
          {
            filePath: fileFeat1Md,
            relativePath: 'README.md',
            worktreeId: wsRepo2Feat1,
            language: 'markdown'
          }
        ]
      },
      markdownFrontmatterVisible: {
        [fileFeat1Md]: false
      },
      browserTabsByWorktree: {
        [wsRepo2Feat1]: [
          makeBrowserTab(bwFeat1, wsRepo2Feat1, 'https://example.invalid/feat1', 'Feat 1')
        ]
      },
      browserPagesByWorkspace: {
        [bwFeat1]: [
          makeBrowserPage('bp-f1-1', bwFeat1, wsRepo2Feat1, 'https://example.invalid/feat1')
        ]
      },
      activeTabIdByWorktree: {
        [wsRepo1]: 'tab-r1',
        [wsRepo2Main]: 'tab-r2-main',
        [wsRepo2Feat1]: 'tab-r2-f1-b',
        [wsRepo2Feat2]: 'tab-r2-f2'
      },
      activeTabTypeByWorktree: {
        [wsRepo1]: 'terminal',
        [wsRepo2Main]: 'terminal',
        [wsRepo2Feat1]: 'editor',
        [wsRepo2Feat2]: 'terminal'
      },
      activeFileIdByWorktree: {
        [wsRepo2Feat1]: fileFeat1Md
      },
      activeBrowserTabIdByWorktree: {
        [wsRepo2Feat1]: bwFeat1
      },
      unifiedTabs: {
        [wsRepo1]: [makeUnifiedTab('tab-r1', 'tab-r1', wsRepo1, 'g-r1', 'terminal', 'Terminal')],
        [wsRepo2Main]: [
          makeUnifiedTab('tab-r2-main', 'tab-r2-main', wsRepo2Main, 'g-r2-main', 'terminal', 'T')
        ],
        [wsRepo2Feat1]: [
          makeUnifiedTab('tab-r2-f1', 'tab-r2-f1', wsRepo2Feat1, 'g-f1', 'terminal', 'T1'),
          makeUnifiedTab('tab-r2-f1-b', 'tab-r2-f1-b', wsRepo2Feat1, 'g-f1', 'terminal', 'T2'),
          makeUnifiedTab('ed-f1', fileFeat1, wsRepo2Feat1, 'g-f1', 'editor', 'index.ts'),
          makeUnifiedTab('ed-f1-md', fileFeat1Md, wsRepo2Feat1, 'g-f1', 'editor', 'README.md'),
          makeUnifiedTab('br-f1', bwFeat1, wsRepo2Feat1, 'g-f1', 'browser', 'Feat 1')
        ],
        [wsRepo2Feat2]: [
          makeUnifiedTab('tab-r2-f2', 'tab-r2-f2', wsRepo2Feat2, 'g-f2', 'terminal', 'T')
        ]
      },
      tabGroups: {
        [wsRepo1]: [makeGroup('g-r1', wsRepo1, ['tab-r1'])],
        [wsRepo2Main]: [makeGroup('g-r2-main', wsRepo2Main, ['tab-r2-main'])],
        [wsRepo2Feat1]: [
          {
            id: 'g-f1',
            worktreeId: wsRepo2Feat1,
            activeTabId: 'tab-r2-f1-b',
            tabOrder: ['tab-r2-f1', 'tab-r2-f1-b', 'ed-f1', 'ed-f1-md', 'br-f1'],
            recentTabIds: ['tab-r2-f1', 'ed-f1', 'tab-r2-f1-b']
          }
        ],
        [wsRepo2Feat2]: [makeGroup('g-f2', wsRepo2Feat2, ['tab-r2-f2'])]
      },
      activeGroupIdByWorktree: {
        [wsRepo1]: 'g-r1',
        [wsRepo2Main]: 'g-r2-main',
        [wsRepo2Feat1]: 'g-f1',
        [wsRepo2Feat2]: 'g-f2'
      }
    }

    store = createStore()
    store.setWorkspaceSession(initialSession)
    const initialFeat2Ref =
      store.getWorkspaceSession().terminalLayoutsByTabId['tab-r2-f2']?.scrollbackRefsByLeafId?.[
        leafF2A
      ]
    expect(initialFeat2Ref).toMatch(/^v1-[0-9a-f]{32}$/)
    expect(await store.readTerminalScrollbackSnapshotAsync(initialFeat2Ref!)).toBe(sharedBuffer2)

    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    const ports = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipService({
      ...ports,
      windows: {
        ...ports.windows,
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: (request) => {
          liveWindows.add(request.windowKey)
          return true
        },
        closeWindow: (key) => {
          liveWindows.delete(key)
        },
        waitUntilReady: async () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        listRegisteredWindowKeys: () => [...liveWindows]
      },
      catalog: {
        ...ports.catalog,
        hasProject: (_hostId, repoId) => repoId === 'repo-001' || repoId === 'repo-002',
        getMembershipInput: () => ({
          rows: [
            wt(wsRepo1, 'repo-001'),
            wt(wsRepo2Main, 'repo-002'),
            wt(wsRepo2Feat1, 'repo-002'),
            wt(wsRepo2Feat2, 'repo-002')
          ]
        })
      }
    })

    const mainEvent = registerWindow('main', MAIN_WINDOW_KEY, 701)
    const runtime = {
      windowOwnership: ownership,
      resolveWorkspaceIdentity: (key: string) => workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key),
      closeTerminalSurfaceFromRenderer: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields read by registerSessionHandlers.
    registerSessionHandlers(
      store,
      runtime as unknown as OrcaRuntimeService,
      ipcMain,
      resolveTestSender
    )

    // 1. Pop out repo-002 into a project window.
    const claimed = await ownership.claim(
      { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-002' },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      throw new Error('expected project claim to succeed')
    }
    const projectWindowKey = claimed.windowKey
    const projectEvent = registerWindow('project', projectWindowKey, 702)

    // 2. Project window sends its first debounced patch + shutdown checkpoint BEFORE hydrating repo-002's
    //    unvisited feature workspaces (mirroring the exact normal-profile repro).
    const emptyProjectView = {
      workspaces: allRepo2Workspaces,
      scrollback: {},
      editorDrafts: {},
      groups: {
        [wsRepo2Feat1]: { 'g-f1': { activeTabId: 'tab-r2-f1', recentTabIds: ['tab-r2-f1'] } }
      },
      panes: {
        'tab-r2-f1': { activeLeafId: leafF1A, expandedLeafId: null }
      }
    }

    await invokeIpc(
      'session:patch-entries',
      projectEvent,
      {
        fields: {
          localOnlyScrollbackByTabId: {},
          browserPagesByWorkspace: {},
          activeTabIdByWorktree: { [wsRepo2Main]: 'tab-r2-main' },
          activeTabTypeByWorktree: { [wsRepo2Main]: 'terminal' },
          markdownFrontmatterVisible: {}
        },
        entries: {}
      },
      undefined,
      emptyProjectView
    )

    const checkpoint = createRendererShutdownCheckpointService(store, () => [], undefined, {
      ownerOf: (ws) => ownership.ownerOf(ws),
      shareOf: (windowKey, ws) => ownership.shareOf(windowKey, ws),
      updateWindowView: (key, update) => ownership.updateWindowView(key, update),
      hasSecondaryClaims: () => ownership.hasSecondaryClaims(),
      runtimeRehydration: ownership.runtimeRehydration
    })
    checkpoint.stage(
      {
        sessions: [
          {
            state: {
              activeRepoId: 'repo-002',
              activeWorktreeId: wsRepo2Main,
              activeTabId: 'tab-r2-main',
              tabsByWorktree: {},
              terminalLayoutsByTabId: {},
              localOnlyScrollbackByTabId: {},
              browserPagesByWorkspace: {},
              activeTabIdByWorktree: { [wsRepo2Main]: 'tab-r2-main' },
              activeTabTypeByWorktree: { [wsRepo2Main]: 'terminal' },
              activeFileIdByWorktree: {},
              activeBrowserTabIdByWorktree: {},
              markdownFrontmatterVisible: {}
            },
            view: emptyProjectView
          }
        ],
        ui: {}
      },
      projectWindowKey,
      { windowKey: projectWindowKey, windowKind: 'project', webContentsId: 702 }
    )

    const assertUntouchedRepo2SavedStateIntact = (label: string) => {
      const saved = store.getWorkspaceSession()
      expect(saved.localOnlyScrollbackByTabId?.['tab-r2-f1'], `${label}: feat-1 localOnly`).toEqual(
        { [leafF1A]: parkedOutput1 }
      )
      expect(saved.localOnlyScrollbackByTabId?.['tab-r2-f2'], `${label}: feat-2 localOnly`).toEqual(
        { [leafF2A]: parkedOutput2 }
      )
      expect(
        saved.terminalLayoutsByTabId['tab-r2-f2']?.scrollbackRefsByLeafId,
        `${label}: feat-2 scrollbackRefsByLeafId`
      ).toEqual({ [leafF2A]: initialFeat2Ref })
      expect(
        saved.browserPagesByWorkspace?.[bwFeat1],
        `${label}: feat-1 browserPages`
      ).toHaveLength(1)
      expect(
        saved.openFilesByWorktree?.[wsRepo2Feat1]?.find((f) => f.filePath === fileFeat1)
          ?.dirtyDraftContent,
        `${label}: feat-1 draft`
      ).toBe('// unsaved feat-1 draft\n')
      expect(saved.markdownFrontmatterVisible?.[fileFeat1Md], `${label}: feat-1 frontmatter`).toBe(
        false
      )
      expect(saved.activeTabIdByWorktree?.[wsRepo2Feat1], `${label}: feat-1 activeTabId`).toBe(
        'tab-r2-f1-b'
      )
      expect(saved.activeTabTypeByWorktree?.[wsRepo2Feat1], `${label}: feat-1 activeTabType`).toBe(
        'editor'
      )
      expect(saved.activeFileIdByWorktree?.[wsRepo2Feat1], `${label}: feat-1 activeFileId`).toBe(
        fileFeat1Md
      )
      expect(
        saved.activeBrowserTabIdByWorktree?.[wsRepo2Feat1],
        `${label}: feat-1 activeBrowserTabId`
      ).toBe(bwFeat1)
      expect(
        saved.tabGroups?.[wsRepo2Feat1]?.[0]?.recentTabIds,
        `${label}: feat-1 recentTabIds`
      ).toEqual(['tab-r2-f1', 'ed-f1', 'tab-r2-f1-b'])
      expect(
        saved.terminalLayoutsByTabId['tab-r2-f1']?.activeLeafId,
        `${label}: feat-1 activeLeafId`
      ).toBe(leafF1B)
      expect(
        saved.terminalLayoutsByTabId['tab-r2-f1']?.expandedLeafId,
        `${label}: feat-1 expandedLeafId`
      ).toBe(leafF1B)
    }

    assertUntouchedRepo2SavedStateIntact('pre-rehydration writes')

    // 3. Even if the write-hold barrier is released on a failed read, omitting unhydrated entries
    //    or writing sibling leaves on the same tab must still preserve omitted leaves and entries.
    await invokeIpc('session:release-rehydration-barrier', projectEvent, LOCAL_EXECUTION_HOST_ID)
    await invokeIpc(
      'session:patch',
      projectEvent,
      {
        localOnlyScrollbackByTabId: {
          'tab-r2-main': { [leafR2Main]: 'newly-parked-main' },
          'tab-r2-f1': { [leafF1B]: 'newly-parked-leaf-b' }
        },
        browserPagesByWorkspace: { [bwFeat1]: [] },
        activeTabIdByWorktree: { [wsRepo2Main]: 'tab-r2-main' },
        activeTabTypeByWorktree: { [wsRepo2Main]: 'terminal' },
        markdownFrontmatterVisible: {}
      },
      undefined,
      {
        workspaces: allRepo2Workspaces,
        scrollback: {},
        editorDrafts: {},
        groups: { [wsRepo2Feat1]: { 'g-f1': { activeTabId: 'tab-r2-f1-b' } } },
        panes: { 'tab-r2-f1': { activeLeafId: leafF1B, expandedLeafId: null } }
      }
    )
    expect(store.getWorkspaceSession().localOnlyScrollbackByTabId?.['tab-r2-f1']).toEqual({
      [leafF1A]: parkedOutput1,
      [leafF1B]: 'newly-parked-leaf-b'
    })
    expect(store.getWorkspaceSession().localOnlyScrollbackByTabId?.['tab-r2-main']).toEqual({
      [leafR2Main]: 'newly-parked-main'
    })

    // 4. Scoped session:get returns ONLY the requested moved-in workspaces and KEEPS unhydrated
    //    protection armed until the renderer explicitly confirms apply via session:confirm-rehydration.
    const scopedRead = await invokeSessionGet(projectEvent, LOCAL_EXECUTION_HOST_ID, {
      workspaceKeys: allRepo2Workspaces
    })
    expect(Object.keys(scopedRead.tabsByWorktree).sort()).toEqual([...allRepo2Workspaces].sort())
    expect(scopedRead.tabsByWorktree[wsRepo1]).toBeUndefined()
    expect(scopedRead.localOnlyScrollbackByTabId?.['tab-r2-f1']).toEqual({
      [leafF1A]: parkedOutput1,
      [leafF1B]: 'newly-parked-leaf-b'
    })
    expect(scopedRead.localOnlyScrollbackByTabId?.['tab-r1']).toBeUndefined()

    // Apply failed before confirmation: entries patch setting only leaf B or {} still preserves leaf A & feat-2.
    await invokeIpc('session:patch-entries', projectEvent, {
      fields: {},
      entries: {
        localOnlyScrollbackByTabId: {
          set: {
            'tab-r2-f1': { [leafF1B]: 'updated-leaf-b-before-confirm' },
            'tab-r2-f2': {}
          },
          remove: ['tab-r2-f2']
        },
        browserPagesByWorkspace: {
          set: { [bwFeat1]: [] },
          remove: []
        }
      }
    })
    expect(store.getWorkspaceSession().localOnlyScrollbackByTabId?.['tab-r2-f1']).toEqual({
      [leafF1A]: parkedOutput1,
      [leafF1B]: 'updated-leaf-b-before-confirm'
    })
    expect(store.getWorkspaceSession().localOnlyScrollbackByTabId?.['tab-r2-f2']).toEqual({
      [leafF2A]: parkedOutput2
    })
    expect(store.getWorkspaceSession().browserPagesByWorkspace?.[bwFeat1]).toHaveLength(1)

    // Once the renderer confirms apply, unhydrated protection lifts and explicit updates replace normally.
    await invokeIpc(
      'session:confirm-rehydration',
      projectEvent,
      LOCAL_EXECUTION_HOST_ID,
      allRepo2Workspaces
    )
    await invokeIpc('session:patch-entries', projectEvent, {
      fields: {},
      entries: {
        localOnlyScrollbackByTabId: {
          set: { 'tab-r2-f1': { [leafF1A]: parkedOutput1 } },
          remove: []
        }
      }
    })
    assertUntouchedRepo2SavedStateIntact('post-confirm normal update')

    // 5. Move repo-002 back to main: stale main checkpoint before rehydration must not wipe repo-002,
    //    and main's scoped session:get returns ONLY the moved-back repo-002 workspaces.
    await ownership.release(projectWindowKey)
    expect(ownership.hasSecondaryClaims()).toBe(false)
    checkpoint.stage(
      {
        sessions: [
          {
            state: {
              activeRepoId: 'repo-001',
              activeWorktreeId: wsRepo1,
              activeTabId: 'tab-r1',
              tabsByWorktree: {},
              terminalLayoutsByTabId: {},
              localOnlyScrollbackByTabId: { 'tab-r1': { [leafR1]: 'repo1-parked' } },
              browserPagesByWorkspace: {},
              activeTabIdByWorktree: { [wsRepo1]: 'tab-r1' },
              activeTabTypeByWorktree: { [wsRepo1]: 'terminal' },
              markdownFrontmatterVisible: {}
            },
            view: {
              workspaces: [wsRepo1, ...allRepo2Workspaces],
              scrollback: {},
              editorDrafts: {}
            }
          }
        ],
        ui: {}
      },
      MAIN_WINDOW_KEY,
      { windowKey: MAIN_WINDOW_KEY, windowKind: 'main', webContentsId: 701 }
    )
    assertUntouchedRepo2SavedStateIntact('move-back to main pre-rehydration')

    const mainScopedRead = await invokeSessionGet(mainEvent, LOCAL_EXECUTION_HOST_ID, {
      workspaceKeys: allRepo2Workspaces
    })
    expect(Object.keys(mainScopedRead.tabsByWorktree).sort()).toEqual(
      [...allRepo2Workspaces].sort()
    )
    expect(mainScopedRead.tabsByWorktree[wsRepo1]).toBeUndefined()
    expect(mainScopedRead.localOnlyScrollbackByTabId?.['tab-r2-f1']).toEqual({
      [leafF1A]: parkedOutput1
    })
    expect(await store.readTerminalScrollbackSnapshotAsync(initialFeat2Ref!)).toBe(sharedBuffer2)
  })

  it('keeps unhydrated runtime workspace A dirty draft protected when sibling workspace B confirms on the same runtime host', async () => {
    const runtimeHost = toRuntimeExecutionHostId('env-runtime-ab')
    const wsA = 'repo-rt::/remote/ws-a'
    const wsB = 'repo-rt::/remote/ws-b'
    const fileA = '/remote/ws-a/src/a.ts'
    const fileB = '/remote/ws-b/src/b.ts'
    const leafA = '20000000-0000-4000-8000-000000000001'
    const leafB = '20000000-0000-4000-8000-000000000002'

    store = createStore()
    store.setWorkspaceSession(
      {
        activeRepoId: 'repo-rt',
        activeWorktreeId: wsA,
        activeTabId: 'tab-a',
        tabsByWorktree: {
          [wsA]: [
            {
              id: 'tab-a',
              ptyId: null,
              worktreeId: wsA,
              title: 'Terminal',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 100
            }
          ],
          [wsB]: [
            {
              id: 'tab-b',
              ptyId: null,
              worktreeId: wsB,
              title: 'Terminal',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 100
            }
          ]
        },
        terminalLayoutsByTabId: {
          'tab-a': {
            root: { type: 'leaf', leafId: leafA },
            activeLeafId: leafA,
            expandedLeafId: null
          },
          'tab-b': {
            root: { type: 'leaf', leafId: leafB },
            activeLeafId: leafB,
            expandedLeafId: null
          }
        },
        localOnlyScrollbackByTabId: {
          'tab-a': { [leafA]: 'runtime-a-parked' },
          'tab-b': { [leafB]: 'runtime-b-parked' }
        },
        openFilesByWorktree: {
          [wsA]: [
            {
              filePath: fileA,
              relativePath: 'src/a.ts',
              worktreeId: wsA,
              language: 'typescript',
              dirtyDraftContent: '// unsaved runtime A draft\n'
            }
          ],
          [wsB]: [
            {
              filePath: fileB,
              relativePath: 'src/b.ts',
              worktreeId: wsB,
              language: 'typescript',
              dirtyDraftContent: '// unsaved runtime B draft v1\n'
            }
          ]
        }
      },
      runtimeHost
    )

    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    const ports = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipService({
      ...ports,
      windows: {
        ...ports.windows,
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: (request) => {
          liveWindows.add(request.windowKey)
          return true
        },
        closeWindow: (key) => {
          liveWindows.delete(key)
        },
        waitUntilReady: async () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        listRegisteredWindowKeys: () => [...liveWindows]
      },
      catalog: {
        ...ports.catalog,
        hasProject: (_hostId, repoId) => repoId === 'repo-rt',
        getMembershipInput: () => ({
          rows: [
            wt(wsA, 'repo-rt', { hostId: runtimeHost }),
            wt(wsB, 'repo-rt', { hostId: runtimeHost })
          ]
        })
      }
    })

    registerWindow('main', MAIN_WINDOW_KEY, 801)
    const runtime = {
      windowOwnership: ownership,
      resolveWorkspaceIdentity: (key: string) => workspaceIdentityOf(runtimeHost, key),
      closeTerminalSurfaceFromRenderer: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields read by registerSessionHandlers.
    registerSessionHandlers(
      store,
      runtime as unknown as OrcaRuntimeService,
      ipcMain,
      resolveTestSender
    )

    const claimed = await ownership.claim(
      { kind: 'project', hostId: runtimeHost, repoId: 'repo-rt' },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      throw new Error('expected runtime project claim to succeed')
    }
    const projectEvent = registerWindow('project', claimed.windowKey, 802)

    // Workspace A fails to hydrate, while B applies and confirms ONLY [wsB] (and A's write hold releases).
    await invokeIpc('session:confirm-rehydration', projectEvent, runtimeHost, [wsB])
    await invokeIpc('session:release-rehydration-barrier', projectEvent, runtimeHost)

    // A subsequent B-only patch omitting A must preserve A's dirty draft and parked scrollback while updating B.
    await invokeIpc(
      'session:patch',
      projectEvent,
      {
        openFilesByWorktree: {
          [wsB]: [
            {
              filePath: fileB,
              relativePath: 'src/b.ts',
              worktreeId: wsB,
              language: 'typescript',
              dirtyDraftContent: '// unsaved runtime B draft v2\n'
            }
          ]
        },
        localOnlyScrollbackByTabId: {
          'tab-b': { [leafB]: 'runtime-b-updated' }
        }
      },
      runtimeHost
    )

    const saved = store.getWorkspaceSession(runtimeHost)
    expect(saved.openFilesByWorktree?.[wsA]?.[0]?.dirtyDraftContent).toBe(
      '// unsaved runtime A draft\n'
    )
    expect(saved.localOnlyScrollbackByTabId?.['tab-a']).toEqual({ [leafA]: 'runtime-a-parked' })
    expect(saved.openFilesByWorktree?.[wsB]?.[0]?.dirtyDraftContent).toBe(
      '// unsaved runtime B draft v2\n'
    )
    expect(saved.localOnlyScrollbackByTabId?.['tab-b']).toEqual({ [leafB]: 'runtime-b-updated' })
  })
})
