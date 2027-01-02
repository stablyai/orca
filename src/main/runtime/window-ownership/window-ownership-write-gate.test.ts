import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain, type BrowserWindow } from 'electron'

const ipcHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      ipcHandlers.set(channel, handler)
  }
}))

import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import { createRendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { registerSessionHandlers } from '../../ipc/session'
import { setActiveSink } from '../../observability/tracer'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../orca-runtime'
import { RemoteServerLayoutManager } from '../workspace-layout/remote-server-layout-client'
import {
  hasFullTrustWindow,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  windowOfSender,
  type AppWindowKind
} from '../../window/app-window-registry'
import type { SessionSenderResolver } from '../../ipc/session-write-trace'

const resolveTestSender: SessionSenderResolver = (event) => {
  const s = event?.sender ? windowOfSender(event.sender) : null
  if (s) {
    return s.trust === 'full'
      ? { windowKey: s.windowKey, windowKind: s.kind, webContentsId: s.webContentsId }
      : null
  }
  return hasFullTrustWindow() ? null : { windowKey: MAIN_WINDOW_KEY }
}
import { fenceWindowSessionEntriesPatch } from './window-view/window-view-entries-fence'
import { fenceWindowSessionPatch } from './window-view/window-view-save-fence'

const SHARED_BOT_HOST = toRuntimeExecutionHostId('shared-bot-fc65aae6-2865-477e-8b8b-97a37f55faa0')
const SHARED_BOT_FOLDER = 'folder:61e6c999-e779-4b3b-b284-2180ef0dc1c9'
const OTHER_BOT_FOLDER = 'folder:other-bot-home'
const LOCAL_WS_MAIN = 'repo-a::/work/main-ws'
const LOCAL_WS_POPOUT = 'repo-a::/work/popout-ws'

type TraceRecord = {
  readonly name: string
  readonly attributes: Record<string, unknown>
}

function makeFakeWindow(webContentsId: number): BrowserWindow {
  const win = {
    isDestroyed: () => false,
    isFocused: () => false,
    on: () => win,
    off: () => win,
    once: () => win,
    webContents: {
      id: webContentsId,
      isDestroyed: () => false,
      once: () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double satisfies BrowserWindow fields read by registerAppWindow/windowOfSender.
  return win as unknown as BrowserWindow
}

function registerWindow(kind: AppWindowKind, windowKey: string, webContentsId: number) {
  const win = makeFakeWindow(webContentsId)
  registerAppWindow(win, { kind, restore: 'none', windowKey })
  return { sender: win.webContents }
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
    groupId,
    worktreeId,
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
    recentTabIds: [...tabOrder]
  }
}

describe('multi-window ownership write gates and writer attribution', () => {
  let tempDir: string
  let store: Store
  let traceRecords: TraceRecord[]

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-window-write-gate-'))
    testState.dir = tempDir
    ipcHandlers.clear()
    resetAppWindowRegistryForTests()
    traceRecords = []
    setActiveSink({
      push: (record) => {
        const cloned: unknown = JSON.parse(JSON.stringify(record))
        if (
          typeof cloned === 'object' &&
          cloned !== null &&
          'name' in cloned &&
          typeof cloned.name === 'string' &&
          'attributes' in cloned &&
          typeof cloned.attributes === 'object' &&
          cloned.attributes !== null
        ) {
          traceRecords.push({
            name: cloned.name,
            attributes: Object.fromEntries(Object.entries(cloned.attributes))
          })
        }
      },
      flush: () => {},
      close: () => {}
    })
  })

  afterEach(async () => {
    vi.useRealTimers()
    setActiveSink(null)
    resetAppWindowRegistryForTests()
    await closeTestStores()
    rmSync(tempDir, { recursive: true, force: true })
  })

  function invokeIpc(channel: string, event: unknown, ...args: unknown[]) {
    const handler = ipcHandlers.get(channel)
    if (!handler) {
      throw new Error(`Missing IPC handler: ${channel}`)
    }
    return handler(event, ...args)
  }

  it('regression guard: rejects non-owner session writes, tabListChangedAtByWorktree, and close-terminal-surface while attributing writers', async () => {
    const homeGroupId = `headless-terminals:${SHARED_BOT_FOLDER}`
    const homeTab = makeUnifiedTab(
      'structured-agent-session-home',
      'home-session',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'agent-session',
      'Home'
    )
    const staleBrowserTabs = [
      makeBrowserTab('bw-1', SHARED_BOT_FOLDER, 'https://linear.app/1', 'Linear'),
      makeBrowserTab('bw-2', SHARED_BOT_FOLDER, 'https://linear.app/2', 'Linear'),
      makeBrowserTab('bw-3', SHARED_BOT_FOLDER, 'https://www.google.com/search?q=mobbin', 'mobbin')
    ]
    const staleBrowserPages: Record<string, PersistedBrowserPage[]> = {
      'bw-1': [makeBrowserPage('bp-1', 'bw-1', SHARED_BOT_FOLDER, 'https://linear.app/1')],
      'bw-2': [makeBrowserPage('bp-2', 'bw-2', SHARED_BOT_FOLDER, 'https://linear.app/2')],
      'bw-3': [
        makeBrowserPage('bp-3', 'bw-3', SHARED_BOT_FOLDER, 'https://www.google.com/search?q=mobbin')
      ]
    }
    const staleUnifiedTabs = [
      homeTab,
      makeUnifiedTab('bt-1', 'bw-1', SHARED_BOT_FOLDER, homeGroupId, 'browser', 'Linear'),
      makeUnifiedTab('bt-2', 'bw-2', SHARED_BOT_FOLDER, homeGroupId, 'browser', 'Linear'),
      makeUnifiedTab('bt-3', 'bw-3', SHARED_BOT_FOLDER, homeGroupId, 'browser', 'mobbin')
    ]
    const staleGroup = makeGroup(homeGroupId, SHARED_BOT_FOLDER, [
      homeTab.id,
      'bt-1',
      'bt-2',
      'bt-3'
    ])
    const cleanGroup = makeGroup(homeGroupId, SHARED_BOT_FOLDER, [homeTab.id])

    const initialSharedBotSession: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: SHARED_BOT_FOLDER,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      browserTabsByWorktree: { [SHARED_BOT_FOLDER]: staleBrowserTabs },
      browserPagesByWorkspace: staleBrowserPages,
      unifiedTabs: { [SHARED_BOT_FOLDER]: staleUnifiedTabs },
      tabGroups: { [SHARED_BOT_FOLDER]: [staleGroup] },
      activeTabIdByWorktree: { [SHARED_BOT_FOLDER]: 'bt-3' }
    }

    store = createStore()
    store.parts.sessionSnapshots.setWorkspaceSession(initialSharedBotSession, SHARED_BOT_HOST)

    const mainEvent = registerWindow('main', MAIN_WINDOW_KEY, 101)
    const botEvent = registerWindow('bot', 'win-bot', 202)
    const owners = new Map<WorkspaceIdentity, string>([
      [workspaceIdentityOf(SHARED_BOT_HOST, SHARED_BOT_FOLDER), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OTHER_BOT_FOLDER), 'win-bot'],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, LOCAL_WS_MAIN), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, LOCAL_WS_POPOUT), 'win-bot']
    ])
    const closeSurfaceMock = vi.fn(async () => {})
    const runtime = {
      parts: {
        window: {
          windowOwnership: {
            ready: Promise.resolve(),
            ownerOf: (ws: WorkspaceIdentity) => owners.get(ws) ?? MAIN_WINDOW_KEY,
            hasSecondaryClaims: () => true,
            getWindowView: () => ({ activeWorkspace: null, activeRepoId: null }),
            updateWindowView: () => {},
            groups: {
              ownerOfTab: (ws: WorkspaceIdentity) => owners.get(ws) ?? MAIN_WINDOW_KEY
            }
          }
        },
        catalog: {
          resolveWorkspaceIdentity: (key: string) =>
            key === SHARED_BOT_FOLDER
              ? workspaceIdentityOf(SHARED_BOT_HOST, key)
              : workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key)
        },
        layout: { remoteServerLayouts: new RemoteServerLayoutManager(() => ({ kind: 'all' })) },
        tabClose: { closeTerminalSurfaceFromRenderer: closeSurfaceMock }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields read by registerSessionHandlers.
    registerSessionHandlers(
      store,
      runtime as unknown as OrcaRuntimeService,
      ipcMain,
      resolveTestSender
    )

    // 1. Regression guard: current owner (main) closes 3 browser tabs while a secondary bot window is open.
    const ownerCloseResult = await invokeIpc(
      'session:patch-entries',
      mainEvent,
      {
        fields: {},
        entries: {
          unifiedTabs: { set: { [SHARED_BOT_FOLDER]: [homeTab] }, remove: [] },
          tabGroups: { set: { [SHARED_BOT_FOLDER]: [cleanGroup] }, remove: [] },
          activeTabIdByWorktree: { set: { [SHARED_BOT_FOLDER]: homeTab.id }, remove: [] },
          browserTabsByWorktree: { set: {}, remove: [SHARED_BOT_FOLDER] },
          browserPagesByWorkspace: { set: {}, remove: ['bw-1', 'bw-2', 'bw-3'] }
        }
      },
      SHARED_BOT_HOST
    )
    expect(ownerCloseResult).toMatchObject({ status: 'applied' })
    expect(store.getWorkspaceSession(SHARED_BOT_HOST).unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([
      homeTab
    ])
    expect(store.getWorkspaceSession(SHARED_BOT_HOST).browserTabsByWorktree).toEqual({})

    // 2. Non-owner bot window sends stale session:patch-entries carrying the 3 closed browser tabs.
    const staleEntriesResult = await invokeIpc(
      'session:patch-entries',
      botEvent,
      {
        fields: {},
        entries: {
          unifiedTabs: { set: { [SHARED_BOT_FOLDER]: staleUnifiedTabs }, remove: [] },
          tabGroups: { set: { [SHARED_BOT_FOLDER]: [staleGroup] }, remove: [] },
          activeTabIdByWorktree: { set: { [SHARED_BOT_FOLDER]: 'bt-3' }, remove: [] },
          browserTabsByWorktree: { set: { [SHARED_BOT_FOLDER]: staleBrowserTabs }, remove: [] },
          browserPagesByWorkspace: { set: staleBrowserPages, remove: [] },
          tabListChangedAtByWorktree: { set: { [SHARED_BOT_FOLDER]: 9999 }, remove: [] }
        }
      },
      SHARED_BOT_HOST
    )
    expect(staleEntriesResult).toMatchObject({ status: 'unchanged' })

    // 3. Non-owner bot window sends stale session:patch and session:set for the same workspace.
    await invokeIpc(
      'session:patch',
      botEvent,
      {
        unifiedTabs: { [SHARED_BOT_FOLDER]: staleUnifiedTabs },
        tabGroups: { [SHARED_BOT_FOLDER]: [staleGroup] },
        activeTabIdByWorktree: { [SHARED_BOT_FOLDER]: 'bt-3' },
        browserTabsByWorktree: { [SHARED_BOT_FOLDER]: staleBrowserTabs },
        browserPagesByWorkspace: staleBrowserPages
      },
      SHARED_BOT_HOST
    )
    await invokeIpc('session:set', botEvent, initialSharedBotSession, SHARED_BOT_HOST)

    // 4. Non-owner bot window runs shutdown checkpoint staging with stale state.
    const checkpoint = createRendererShutdownCheckpointService(store, () => [], undefined, {
      ownerOf: (ws) => owners.get(ws) ?? MAIN_WINDOW_KEY,
      updateWindowView: () => {},
      hasSecondaryClaims: () => true
    })
    checkpoint.stage(
      {
        sessions: [{ hostId: SHARED_BOT_HOST, state: initialSharedBotSession }],
        ui: {}
      },
      'win-bot',
      { windowKey: 'win-bot', windowKind: 'bot', webContentsId: 202 }
    )

    // Closed browser tabs stay closed across all four non-owner write attempts.
    const afterSharedBot = store.getWorkspaceSession(SHARED_BOT_HOST)
    expect(afterSharedBot.unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([homeTab])
    expect(afterSharedBot.tabGroups?.[SHARED_BOT_FOLDER]).toEqual([cleanGroup])
    expect(afterSharedBot.activeTabIdByWorktree?.[SHARED_BOT_FOLDER]).toBe(homeTab.id)
    expect(afterSharedBot.browserTabsByWorktree).toEqual({})
    expect(afterSharedBot.browserPagesByWorkspace).toEqual({})
    expect(afterSharedBot.tabListChangedAtByWorktree).toBeUndefined()

    // 5. Non-owner bot window also cannot close terminal surfaces in main's workspace.
    await invokeIpc('session:close-terminal-surface', botEvent, {
      worktreeId: LOCAL_WS_MAIN,
      target: { kind: 'tab', tabId: 'term-1' },
      reason: 'user'
    })
    expect(closeSurfaceMock).not.toHaveBeenCalled()

    await invokeIpc('session:close-terminal-surface', mainEvent, {
      worktreeId: LOCAL_WS_MAIN,
      target: { kind: 'tab', tabId: 'term-1' },
      reason: 'user'
    })
    expect(closeSurfaceMock).toHaveBeenCalledTimes(1)

    // 6. Verify main-side session-write traces attribute the writer window and mark rejected foreign writes.
    const sessionSpans = traceRecords.filter((r) => r.name === 'persistence.session-write')
    expect(
      sessionSpans.some(
        (r) =>
          r.attributes['session.op'] === 'patch-entries' &&
          r.attributes['window.key'] === MAIN_WINDOW_KEY &&
          r.attributes['window.kind'] === 'main' &&
          r.attributes['renderer.webContentsId'] === 101 &&
          r.attributes['session.outcome'] === 'applied'
      )
    ).toBe(true)
    expect(
      sessionSpans.some(
        (r) =>
          r.attributes['session.op'] === 'patch-entries' &&
          r.attributes['window.key'] === 'win-bot' &&
          r.attributes['window.kind'] === 'bot' &&
          r.attributes['renderer.webContentsId'] === 202 &&
          r.attributes['session.outcome'] === 'unchanged' &&
          r.attributes['session.rejectedForeign'] === true
      )
    ).toBe(true)
    expect(
      sessionSpans.some(
        (r) =>
          r.attributes['session.op'] === 'shutdown-stage' &&
          r.attributes['window.key'] === 'win-bot' &&
          r.attributes['window.kind'] === 'bot' &&
          r.attributes['renderer.webContentsId'] === 202 &&
          r.attributes['session.rejectedForeign'] === true
      )
    ).toBe(true)
  })

  it('fences layout and tab maps on local partitions too (not only runtime partitions) and protects desktop relays', async () => {
    const owners = new Map<WorkspaceIdentity, string>([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, LOCAL_WS_MAIN), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, LOCAL_WS_POPOUT), 'win-bot']
    ])
    const ownerOf = (ws: WorkspaceIdentity) => owners.get(ws) ?? MAIN_WINDOW_KEY
    const stored: WorkspaceSessionState = {
      activeRepoId: 'repo-a',
      activeWorktreeId: LOCAL_WS_MAIN,
      activeTabId: 'tab-main',
      tabsByWorktree: {
        [LOCAL_WS_MAIN]: [
          {
            id: 'tab-main',
            ptyId: 'pty-main',
            worktreeId: LOCAL_WS_MAIN,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-main': { root: null, activeLeafId: null, expandedLeafId: null }
      },
      unifiedTabs: {
        [LOCAL_WS_MAIN]: [
          makeUnifiedTab('tab-main', 'tab-main', LOCAL_WS_MAIN, 'g-main', 'terminal', 'Terminal')
        ]
      },
      tabGroups: {
        [LOCAL_WS_MAIN]: [makeGroup('g-main', LOCAL_WS_MAIN, ['tab-main'])]
      },
      browserTabsByWorktree: {}
    }

    const staleLocalEntries = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          unifiedTabs: {
            set: {
              [LOCAL_WS_MAIN]: [
                makeUnifiedTab('stale-b', 'bw-stale', LOCAL_WS_MAIN, 'g-main', 'browser', 'Stale')
              ]
            },
            remove: []
          },
          tabGroups: {
            set: { [LOCAL_WS_MAIN]: [makeGroup('g-main', LOCAL_WS_MAIN, ['stale-b'])] },
            remove: []
          },
          browserTabsByWorktree: {
            set: {
              [LOCAL_WS_MAIN]: [makeBrowserTab('bw-stale', LOCAL_WS_MAIN, 'https://stale', 'Stale')]
            },
            remove: []
          },
          terminalLayoutsByTabId: {
            set: { 'tab-main': { root: null, activeLeafId: 'hijacked', expandedLeafId: null } },
            remove: []
          }
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      'win-bot',
      ownerOf,
      true
    )
    expect(staleLocalEntries.rejectedForeignWrite).toBe(true)
    expect(staleLocalEntries.entriesPatch.entries).toEqual({})

    const staleLocalPatch = fenceWindowSessionPatch(
      stored,
      {
        unifiedTabs: {
          [LOCAL_WS_MAIN]: [
            makeUnifiedTab('stale-b', 'bw-stale', LOCAL_WS_MAIN, 'g-main', 'browser', 'Stale')
          ]
        },
        tabGroups: {
          [LOCAL_WS_MAIN]: [makeGroup('g-main', LOCAL_WS_MAIN, ['stale-b'])]
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      'win-bot',
      ownerOf,
      true
    )
    expect(staleLocalPatch.rejectedForeignWrite).toBe(true)
    expect(staleLocalPatch.patch).toEqual({})
  })
  const makeVisit = (name: string, lastVisitedAt: number) => {
    const url = `https://docs.test/${name}`
    return { url, normalizedUrl: url, title: name, lastVisitedAt, visitCount: 1 }
  }

  function setupHistoryEditTest(
    initial: Parameters<Store['parts']['sessionSnapshots']['patchWorkspaceSession']>[0] = {}
  ) {
    store = createStore()
    store.parts.sessionSnapshots.patchWorkspaceSession(initial)
    const main = registerWindow('main', MAIN_WINDOW_KEY, 101)
    const other = registerWindow('bot', 'win-bot', 202)
    let otherWindowOpen = true
    const runtime = {
      parts: {
        window: {
          windowOwnership: {
            ready: Promise.resolve(),
            ownerOf: () => MAIN_WINDOW_KEY,
            hasSecondaryClaims: () => otherWindowOpen,
            getWindowView: () => ({ activeWorkspace: null, activeRepoId: null }),
            updateWindowView: () => {}
          }
        },
        layout: { remoteServerLayouts: new RemoteServerLayoutManager(() => ({ kind: 'all' })) }
      }
    }
    registerSessionHandlers(
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields the session handlers read.
      runtime as unknown as OrcaRuntimeService,
      ipcMain,
      resolveTestSender
    )
    const savedTitles = async (channel: string, event: unknown, change: unknown) => {
      await invokeIpc(channel, event, change)
      return store.getWorkspaceSession().browserUrlHistory?.map(({ title }) => title)
    }
    return {
      main,
      other,
      savedTitles,
      setOtherWindowOpen: (open: boolean) => {
        otherWindowOpen = open
      }
    }
  }

  it('keeps browser history that one window cleared away when another window saves late', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const visit = makeVisit
    const { main, other, savedTitles, setOtherWindowOpen } = setupHistoryEditTest({
      browserUrlHistory: [visit('alpha', 20), visit('beta', 10)]
    })
    const edit = 'session:edit-browser-history'
    const delayed = registerWindow('bot', 'win-delayed', 303)
    await invokeIpc('session:get', delayed)
    const checkpoint = createRendererShutdownCheckpointService(store)

    // An earlier Clear has already reached this window before it imports an old visit.
    await savedTitles(edit, main, { removed: { id: 'prior', since: 0, at: 4 } })
    await savedTitles(edit, delayed, {
      captured: { removalId: 'prior', browserUrlHistory: [], workspaceDocHistory: [] }
    })
    const reimport = visit('reimport', 3)
    await savedTitles(edit, delayed, {
      imported: [[reimport.normalizedUrl, reimport.lastVisitedAt]]
    })

    expect(await savedTitles(edit, main, { removed: { id: 'all', since: 0, at: 50 } })).toEqual([])
    // The second Clear reaches the window only after it checkpoints for reload.
    const reload = { ...store.getWorkspaceSession(), browserUrlHistory: [reimport] }
    const reloading = checkpoint.stage({ sessions: [{ state: reload }], ui: {} }, 'win-delayed')
    expect(reloading.staged.ok).toBe(true)
    expect((await reloading.durable).ok).toBe(true)
    const lateSave = { browserUrlHistory: [visit('alpha', 20), visit('beta', 10)] }
    expect(await savedTitles('session:patch', other, lateSave)).toEqual([])
    const entriesSave = { fields: lateSave, entries: {} }
    expect(await savedTitles('session:patch-entries', other, entriesSave)).toEqual([])
    const unseen = { browserUrlHistory: [visit('unseen', 15)] }
    expect(await savedTitles('session:patch', other, unseen)).toEqual([])
    // Keep the clear's Undo open beyond the ordinary late-save window.
    vi.setSystemTime(Date.now() + 70_000)
    expect(await savedTitles('session:patch', other, lateSave)).toEqual([])
    const pending = {
      browserUrlHistory: [visit('alpha', 25), visit('peer', 15)],
      workspaceDocHistory: []
    }
    expect(await savedTitles('session:patch', other, pending)).toEqual([])
    await savedTitles(edit, other, { captured: { removalId: 'all', ...pending } })
    const imported = visit('imported', 5)
    await savedTitles(edit, other, { imported: [[imported.normalizedUrl, imported.lastVisitedAt]] })
    await savedTitles(edit, delayed, { imported: [[imported.normalizedUrl, 9]] })
    const revisit = {
      browserUrlHistory: [visit('alpha', 60), visit('beta', 10), imported]
    }
    expect(await savedTitles('session:patch', other, revisit)).toEqual(['alpha', 'imported'])
    // The window still awaiting Clear cannot overwrite a peer's post-clear import.
    await savedTitles('session:patch', delayed, { browserUrlHistory: [visit('imported', 9)] })
    expect(store.getWorkspaceSession().browserUrlHistory?.at(-1)).toEqual(imported)
    const undoOf = (removalId: string) => ({
      restored: { removalId, browserUrlHistory: [visit('alpha', 20)], workspaceDocHistory: [] }
    })
    expect(await savedTitles(edit, main, undoOf('all'))).toEqual([
      'alpha',
      'peer',
      'beta',
      'imported',
      'reimport'
    ])
    expect(await savedTitles('session:patch', other, lateSave)).toContain('beta')

    const { normalizedUrl } = visit('alpha', 60)
    vi.setSystemTime(Date.now() + 70_000)
    await savedTitles(edit, main, { removed: { id: 'one', normalizedUrl, at: 70 } })
    // A second edit after expiry must neither lose a delayed capture nor restore the first deletion.
    vi.setSystemTime(Date.now() + 70_000)
    await savedTitles(edit, main, {
      removed: { id: 'unrelated', normalizedUrl: visit('other', 15).normalizedUrl, at: 75 }
    })
    const doc = {
      docLocation: { kind: 'workspace-doc', worktreeId: 'w', filePath: '/notes.md' },
      title: 'Notes',
      lastVisitedAt: 40,
      visitCount: 1
    }
    const captured = {
      removalId: 'all',
      browserUrlHistory: [visit('alpha', 30)],
      workspaceDocHistory: [doc]
    }
    const oldVisit = { browserUrlHistory: captured.browserUrlHistory }
    const remaining = ['peer', 'beta', 'imported', 'reimport']
    expect(await savedTitles('session:patch', delayed, oldVisit)).toEqual(remaining)
    expect(await savedTitles(edit, delayed, { captured })).toEqual(remaining)
    expect(await savedTitles('session:patch', delayed, oldVisit)).toEqual(remaining)
    expect(store.getWorkspaceSession().workspaceDocHistory).toEqual([doc])
    expect(await savedTitles(edit, other, { removed: { id: 'second', since: 0, at: 80 } })).toEqual(
      []
    )
    expect(await savedTitles(edit, main, undoOf('one'))).toEqual(['alpha'])
    // The peer still has its old rows when the clearing window replaces its Undo.
    vi.setSystemTime(Date.now() + 70_000)
    await savedTitles(edit, other, { removed: { id: 'narrow', since: 85, at: 90 } })
    setOtherWindowOpen(false)
    expect(await savedTitles('session:patch', main, lateSave)).toEqual(['alpha'])

    const state = { ...store.getWorkspaceSession(), ...lateSave }
    const last = checkpoint.stage({ sessions: [{ state }], ui: {} }, MAIN_WINDOW_KEY)
    expect(last.staged.ok).toBe(true)
    expect((await last.durable).ok).toBe(true)
    expect(store.getWorkspaceSession().browserUrlHistory?.map(({ title }) => title)).toEqual([
      'alpha'
    ])

    // Future-dated rows dropped on an ordinary save or later Clear stay dropped after clock catch-up.
    setOtherWindowOpen(true)
    const tBase = Date.now()
    const skewRow = visit('skew-replay', tBase + 10_000)
    const peerOnlySkew = visit('peer-only-skew', tBase + 10_000)
    vi.setSystemTime(tBase + 20_000)
    await savedTitles('session:patch', main, { browserUrlHistory: [skewRow] })
    await savedTitles(edit, main, { removed: { id: 'clear-a', since: 0, at: tBase + 20_000 } })
    await savedTitles(edit, main, {
      restored: { removalId: 'clear-a', browserUrlHistory: [skewRow], workspaceDocHistory: [] }
    })
    vi.setSystemTime(tBase)
    expect(
      await savedTitles(edit, main, { removed: { id: 'clear-b', since: 0, at: tBase } })
    ).toEqual([])
    expect(
      await savedTitles('session:patch', other, { browserUrlHistory: [peerOnlySkew] })
    ).toEqual([])
    vi.setSystemTime(tBase + 15_000)
    expect(
      await savedTitles('session:patch', other, { browserUrlHistory: [peerOnlySkew] })
    ).toEqual([])
    expect(
      await savedTitles(edit, delayed, {
        captured: { removalId: 'clear-a', browserUrlHistory: [skewRow], workspaceDocHistory: [] }
      })
    ).toEqual([])
  })

  it('keeps post-removal visits from an acknowledged or freshly hydrated peer when the clock steps back before save', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const tClear = Date.UTC(2027, 0, 2, 14, 0, 0)
    vi.setSystemTime(tClear)
    const preClearNormal = makeVisit('existing', tClear - 60_000)
    const { main, other, savedTitles } = setupHistoryEditTest({
      browserUrlHistory: [preClearNormal]
    })
    const edit = 'session:edit-browser-history'
    const unacked = registerWindow('bot', 'win-unacked', 303)
    await invokeIpc('session:get', main)
    await invokeIpc('session:get', other)
    await invokeIpc('session:get', unacked)

    const preClearFuture = makeVisit('pre-clear-future', tClear + 120_000)
    const caughtUpPeerFuture = makeVisit('caught-up-future', tClear + 5_000)
    await savedTitles(edit, main, { removed: { id: 'clear-clock', since: 0, at: tClear } })
    // Peer capture arriving after the clock passed caughtUpPeerFuture still records it as dropped.
    vi.setSystemTime(tClear + 6_000)
    await savedTitles(edit, other, {
      captured: {
        removalId: 'clear-clock',
        browserUrlHistory: [preClearFuture, caughtUpPeerFuture],
        workspaceDocHistory: []
      }
    })
    const fresh = registerWindow('bot', 'win-fresh', 404)
    await invokeIpc('session:get', fresh)

    const tPostVisit = tClear + 20_000
    const postDoc = {
      docLocation: { kind: 'workspace-doc' as const, worktreeId: 'w', filePath: '/post.md' },
      title: 'Post',
      lastVisitedAt: tPostVisit,
      visitCount: 1
    }
    // Step clock back behind removal.at before first save; acknowledged & fresh visits survive,
    // while already-dropped rows (normal or future-dated) stay dropped even from acknowledged `other`.
    vi.setSystemTime(tClear - 10_000)
    await invokeIpc('session:patch', other, {
      browserUrlHistory: [
        makeVisit('post-clear-url', tPostVisit),
        preClearNormal,
        preClearFuture,
        caughtUpPeerFuture
      ],
      workspaceDocHistory: [postDoc]
    })
    await invokeIpc('session:patch', fresh, {
      browserUrlHistory: [makeVisit('fresh-window-url', tPostVisit)]
    })
    await invokeIpc('session:patch', unacked, {
      browserUrlHistory: [preClearFuture, caughtUpPeerFuture]
    })
    expect(store.getWorkspaceSession().browserUrlHistory?.map(({ title }) => title)).toEqual([
      'post-clear-url',
      'fresh-window-url'
    ])
    expect(store.getWorkspaceSession().workspaceDocHistory?.map(({ title }) => title)).toEqual([
      'Post'
    ])

    // Single-item URL and workspace doc deletions: acknowledged revisits survive backward clock step.
    const tDelete = tClear + 30_000
    vi.setSystemTime(tDelete)
    const targetUrl = makeVisit('single-target', tDelete - 5_000)
    const targetDoc = {
      docLocation: { kind: 'workspace-doc' as const, worktreeId: 'w', filePath: '/single.md' },
      title: 'Single',
      lastVisitedAt: tDelete - 5_000,
      visitCount: 1
    }
    await invokeIpc('session:patch', main, {
      browserUrlHistory: [targetUrl],
      workspaceDocHistory: [targetDoc]
    })
    await savedTitles(edit, main, {
      removed: { id: 'del-url', normalizedUrl: targetUrl.normalizedUrl, at: tDelete }
    })
    await savedTitles(edit, main, {
      removed: { id: 'del-doc', docLocation: targetDoc.docLocation, at: tDelete }
    })
    await savedTitles(edit, other, {
      captured: { removalId: 'del-url', browserUrlHistory: [], workspaceDocHistory: [] }
    })
    await savedTitles(edit, other, {
      captured: { removalId: 'del-doc', browserUrlHistory: [], workspaceDocHistory: [] }
    })

    const tRevisit = tDelete + 20_000
    const unackedFutureSingle = makeVisit('single-target', tDelete + 120_000)
    vi.setSystemTime(tDelete + 10_000)
    await invokeIpc('session:patch', other, {
      browserUrlHistory: [makeVisit('single-target', tRevisit)],
      workspaceDocHistory: [{ ...targetDoc, lastVisitedAt: tRevisit }]
    })
    await invokeIpc('session:patch', unacked, { browserUrlHistory: [unackedFutureSingle] })
    // Reloading `unacked` via full local session:get adopts current removals even without did-navigate.
    await invokeIpc('session:get', unacked)
    await invokeIpc('session:patch', unacked, {
      browserUrlHistory: [makeVisit('reloaded-visit', tRevisit)]
    })
    vi.setSystemTime(tDelete + 150_000)
    await invokeIpc('session:patch', unacked, {
      browserUrlHistory: [preClearFuture, caughtUpPeerFuture, unackedFutureSingle, targetUrl]
    })
    expect(
      store
        .getWorkspaceSession()
        .browserUrlHistory?.map(({ title, lastVisitedAt }) => [title, lastVisitedAt])
    ).toEqual([
      ['single-target', tRevisit],
      ['reloaded-visit', tRevisit],
      ['post-clear-url', tPostVisit],
      ['fresh-window-url', tPostVisit]
    ])
    expect(
      store
        .getWorkspaceSession()
        .workspaceDocHistory?.map(({ title, lastVisitedAt }) => [title, lastVisitedAt])
    ).toEqual([
      ['Single', tRevisit],
      ['Post', tPostVisit]
    ])
  })
})
