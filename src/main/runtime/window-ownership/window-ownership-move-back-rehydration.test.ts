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
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import { createRendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { registerSessionHandlers } from '../../ipc/session'
import { setActiveSink } from '../../observability/tracer'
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

const resolveTestSender: SessionSenderResolver = (event) => {
  const s = event?.sender ? windowOfSender(event.sender) : null
  if (s) {
    return s.trust === 'full'
      ? { windowKey: s.windowKey, windowKind: s.kind, webContentsId: s.webContentsId }
      : null
  }
  return hasFullTrustWindow() ? null : { windowKey: MAIN_WINDOW_KEY }
}
import { installDesktopWindowRehydrationLifecycle } from '../../window/ownership/desktop-window-rehydration-lifecycle'
import { teammateViewHostId } from '../../../shared/workspace/identity/teammate-view-owner-name'
import { RuntimeRehydrationBarrier } from './runtime-rehydration-barrier'
import { WindowOwnershipService } from './window-ownership'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

const SHARED_BOT_HOST = toRuntimeExecutionHostId('shared-bot-fc65aae6-2865-477e-8b8b-97a37f55faa0')
const SHARED_BOT_FOLDER = 'folder:61e6c999-e779-4b3b-b284-2180ef0dc1c9'

type TraceRecord = {
  readonly name: string
  readonly attributes: Record<string, unknown>
}

function makeFakeWindow(webContentsId: number): {
  readonly window: BrowserWindow
  readonly emitWebContents: (event: string) => void
} {
  const wcListeners = new Map<string, Set<() => void>>()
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
      on: (event: string, listener: () => void) => {
        let set = wcListeners.get(event)
        if (!set) {
          set = new Set()
          wcListeners.set(event, set)
        }
        set.add(listener)
      },
      off: (event: string, listener: () => void) => {
        wcListeners.get(event)?.delete(listener)
      },
      once: () => {}
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double satisfies BrowserWindow fields read by registerAppWindow/windowOfSender/rehydration lifecycle.
    window: win as unknown as BrowserWindow,
    emitWebContents: (event: string) => {
      for (const listener of wcListeners.get(event) ?? []) {
        listener()
      }
    }
  }
}

function registerWindow(kind: AppWindowKind, windowKey: string, webContentsId: number) {
  const fake = makeFakeWindow(webContentsId)
  registerAppWindow(fake.window, { kind, restore: 'none', windowKey })
  return { sender: fake.window.webContents, emitWebContents: fake.emitWebContents }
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

describe('runtime partition ownership move-back rehydration barrier (item 769)', () => {
  let tempDir: string
  let store: Store
  let traceRecords: TraceRecord[]

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-move-back-rehydrate-'))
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

  it('reproduces item 769 move-back: rejects stale pre-rehydration writes from main after a popped-out bot window closes 3 browser tabs and moves back', async () => {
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

    const prePopOutSession: WorkspaceSessionState = {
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
    store.setWorkspaceSession(prePopOutSession, SHARED_BOT_HOST)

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
        hasBot: (hostId, homeWorkspaceKey, botId) =>
          hostId === SHARED_BOT_HOST &&
          homeWorkspaceKey === SHARED_BOT_FOLDER &&
          botId === 'shared-bot-1',
        getMembershipInput: () => ({
          rows: [wt(SHARED_BOT_FOLDER, 'folder-group:bots', { hostId: SHARED_BOT_HOST })]
        })
      }
    })

    const mainEvent = registerWindow('main', MAIN_WINDOW_KEY, 501)
    const runtime = {
      windowOwnership: ownership,
      resolveWorkspaceIdentity: (key: string) =>
        key === SHARED_BOT_FOLDER
          ? workspaceIdentityOf(SHARED_BOT_HOST, key)
          : workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key),
      closeTerminalSurfaceFromRenderer: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields read by registerSessionHandlers.
    registerSessionHandlers(
      store,
      runtime as unknown as OrcaRuntimeService,
      ipcMain,
      resolveTestSender
    )

    // 1. Pop out the shared-bot folder workspace into a bot window.
    const claimed = await ownership.claim(
      {
        kind: 'bot',
        hostId: SHARED_BOT_HOST,
        homeWorkspaceKey: SHARED_BOT_FOLDER,
        botId: 'shared-bot-1'
      },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      throw new Error('expected bot claim to succeed')
    }
    const botWindowKey = claimed.windowKey
    const botEvent = registerWindow('bot', botWindowKey, 502)
    const sharedBotIdentity = workspaceIdentityOf(SHARED_BOT_HOST, SHARED_BOT_FOLDER)
    expect(ownership.ownerOf(sharedBotIdentity)).toBe(botWindowKey)
    expect(
      ownership.runtimeRehydration.isAwaitingRehydration(botWindowKey, sharedBotIdentity)
    ).toBe(true)

    // 2. Bot window re-hydrates the runtime partition, then closes all 3 browser tabs.
    const botHydrated = await invokeIpc('session:get', botEvent, SHARED_BOT_HOST)
    expect(botHydrated).toMatchObject({
      unifiedTabs: { [SHARED_BOT_FOLDER]: staleUnifiedTabs }
    })
    expect(
      ownership.runtimeRehydration.isAwaitingRehydration(botWindowKey, sharedBotIdentity)
    ).toBe(false)

    const botCloseResult = await invokeIpc(
      'session:patch-entries',
      botEvent,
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
    expect(botCloseResult).toMatchObject({ status: 'applied' })
    expect(store.getWorkspaceSession(SHARED_BOT_HOST).unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([
      homeTab
    ])

    // 3. Bot window closes / moves back to main: hasSecondaryClaims() drops to false,
    //    but main must re-hydrate before it can write the moved-in runtime workspace.
    await ownership.release(botWindowKey)
    expect(ownership.ownerOf(sharedBotIdentity)).toBe(MAIN_WINDOW_KEY)
    expect(ownership.hasSecondaryClaims()).toBe(false)
    expect(
      ownership.runtimeRehydration.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)
    ).toBe(true)

    // 4. Main immediately sends its stale pre-pop-out copy BEFORE calling session:get.
    const staleMainEntries = await invokeIpc(
      'session:patch-entries',
      mainEvent,
      {
        fields: {},
        entries: {
          unifiedTabs: { set: { [SHARED_BOT_FOLDER]: staleUnifiedTabs }, remove: [] },
          tabGroups: { set: { [SHARED_BOT_FOLDER]: [staleGroup] }, remove: [] },
          activeTabIdByWorktree: { set: { [SHARED_BOT_FOLDER]: 'bt-3' }, remove: [] },
          browserTabsByWorktree: { set: { [SHARED_BOT_FOLDER]: staleBrowserTabs }, remove: [] },
          browserPagesByWorkspace: { set: staleBrowserPages, remove: [] }
        }
      },
      SHARED_BOT_HOST
    )
    expect(staleMainEntries).toMatchObject({ status: 'unchanged' })

    await invokeIpc(
      'session:patch',
      mainEvent,
      {
        unifiedTabs: { [SHARED_BOT_FOLDER]: staleUnifiedTabs },
        tabGroups: { [SHARED_BOT_FOLDER]: [staleGroup] },
        activeTabIdByWorktree: { [SHARED_BOT_FOLDER]: 'bt-3' },
        browserTabsByWorktree: { [SHARED_BOT_FOLDER]: staleBrowserTabs },
        browserPagesByWorkspace: staleBrowserPages
      },
      SHARED_BOT_HOST
    )
    await invokeIpc('session:set', mainEvent, prePopOutSession, SHARED_BOT_HOST)

    const checkpoint = createRendererShutdownCheckpointService(store, () => [], undefined, {
      ownerOf: (ws) => ownership.ownerOf(ws),
      shareOf: (windowKey, ws) => ownership.shareOf(windowKey, ws),
      updateWindowView: (key, update) => ownership.updateWindowView(key, update),
      hasSecondaryClaims: () => ownership.hasSecondaryClaims(),
      runtimeRehydration: ownership.runtimeRehydration
    })
    checkpoint.stage(
      {
        sessions: [{ hostId: SHARED_BOT_HOST, state: prePopOutSession }],
        ui: {}
      },
      MAIN_WINDOW_KEY,
      { windowKey: MAIN_WINDOW_KEY, windowKind: 'main', webContentsId: 501 }
    )

    // The 3 closed browser tabs MUST stay closed across all stale pre-rehydration writes from main.
    const stillClean = store.getWorkspaceSession(SHARED_BOT_HOST)
    expect(stillClean.unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([homeTab])
    expect(stillClean.tabGroups?.[SHARED_BOT_FOLDER]).toEqual([cleanGroup])
    expect(stillClean.activeTabIdByWorktree?.[SHARED_BOT_FOLDER]).toBe(homeTab.id)
    expect(stillClean.browserTabsByWorktree).toEqual({})
    expect(stillClean.browserPagesByWorkspace).toEqual({})

    // Main-side trace attributes the rejected pre-rehydration write to main.
    expect(
      traceRecords.some(
        (span) =>
          span.name === 'persistence.session-write' &&
          span.attributes['window.key'] === MAIN_WINDOW_KEY &&
          span.attributes['session.rejectedForeign'] === true
      )
    ).toBe(true)

    // 5. Once main re-hydrates via session:get, it receives the clean state and can write normally again.
    const mainHydrated = await invokeIpc('session:get', mainEvent, SHARED_BOT_HOST)
    expect(mainHydrated).toMatchObject({
      unifiedTabs: { [SHARED_BOT_FOLDER]: [homeTab] },
      browserTabsByWorktree: {}
    })
    expect(
      ownership.runtimeRehydration.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)
    ).toBe(false)

    const newTab = makeUnifiedTab(
      'bt-new',
      'bw-new',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'browser',
      'New'
    )
    const afterRehydrateWrite = await invokeIpc(
      'session:patch-entries',
      mainEvent,
      {
        fields: {},
        entries: {
          unifiedTabs: { set: { [SHARED_BOT_FOLDER]: [homeTab, newTab] }, remove: [] }
        }
      },
      SHARED_BOT_HOST
    )
    expect(afterRehydrateWrite).toMatchObject({ status: 'applied' })
    expect(store.getWorkspaceSession(SHARED_BOT_HOST).unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([
      homeTab,
      newTab
    ])
  })

  it('skips teammate-view hosts, releases barrier on explicit failure fallback or TTL expiry, and clears on renderer reload without wedging shutdown checkpoints', async () => {
    const logs: string[] = []
    let clock = 1_000
    const barrier = new RuntimeRehydrationBarrier({
      ttlMs: 5_000,
      now: () => clock,
      onReleaseLog: (message) => logs.push(message)
    })

    // 1. Teammate-view hosts (shared bot over relay) never enter the rehydration barrier.
    const teammateHost = teammateViewHostId('person:bot-1:home')
    const teammateIdentity = workspaceIdentityOf(teammateHost, 'person:bot-1:home')
    barrier.noteOwnershipChanges([
      { workspace: teammateIdentity, fromWindowKey: 'win-bot', toWindowKey: MAIN_WINDOW_KEY }
    ])
    expect(barrier.hasPendingRehydration(MAIN_WINDOW_KEY, teammateHost)).toBe(false)
    expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, teammateIdentity)).toBe(false)

    // 2. Explicit release after failed session:get retries unblocks writes and shutdown checkpoints.
    const sharedBotIdentity = workspaceIdentityOf(SHARED_BOT_HOST, SHARED_BOT_FOLDER)
    const homeGroupId = `headless-terminals:${SHARED_BOT_FOLDER}`
    const homeTab = makeUnifiedTab(
      'structured-agent-session-home',
      'home-session',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'agent-session',
      'Home'
    )
    const editedTab = makeUnifiedTab(
      'bt-after-fallback',
      'bw-after-fallback',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'browser',
      'After Fallback'
    )
    store = createStore()
    store.setWorkspaceSession(
      {
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        unifiedTabs: { [SHARED_BOT_FOLDER]: [homeTab] }
      },
      SHARED_BOT_HOST
    )

    const mainEvent = registerWindow('main', MAIN_WINDOW_KEY, 601)
    const runtime = {
      windowOwnership: {
        ready: Promise.resolve(),
        ownerOf: () => MAIN_WINDOW_KEY,
        shareOf: () => ({ kind: 'all' as const }),
        hasSecondaryClaims: () => false,
        getWindowView: () => ({ activeWorkspace: null, activeRepoId: null }),
        updateWindowView: () => {},
        runtimeRehydration: barrier,
        groups: { ownerOfTab: () => MAIN_WINDOW_KEY }
      },
      resolveWorkspaceIdentity: (key: string) => workspaceIdentityOf(SHARED_BOT_HOST, key),
      closeTerminalSurfaceFromRenderer: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields read by registerSessionHandlers.
    registerSessionHandlers(
      store,
      runtime as unknown as OrcaRuntimeService,
      ipcMain,
      resolveTestSender
    )

    barrier.noteOwnershipChanges([
      { workspace: sharedBotIdentity, fromWindowKey: 'win-bot', toWindowKey: MAIN_WINDOW_KEY }
    ])
    expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)).toBe(true)

    await invokeIpc('session:release-rehydration-barrier', mainEvent, SHARED_BOT_HOST)
    expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)).toBe(false)
    expect(logs.some((line) => line.includes('renderer-rehydration-failed'))).toBe(true)

    const checkpoint = createRendererShutdownCheckpointService(store, () => [], undefined, {
      ownerOf: () => MAIN_WINDOW_KEY,
      updateWindowView: () => {},
      hasSecondaryClaims: () => false,
      runtimeRehydration: barrier
    })
    checkpoint.stage(
      {
        sessions: [
          {
            hostId: SHARED_BOT_HOST,
            state: {
              activeRepoId: null,
              activeWorktreeId: null,
              activeTabId: null,
              tabsByWorktree: {},
              terminalLayoutsByTabId: {},
              unifiedTabs: { [SHARED_BOT_FOLDER]: [homeTab, editedTab] }
            }
          }
        ],
        ui: {}
      },
      MAIN_WINDOW_KEY
    )
    expect(store.getWorkspaceSession(SHARED_BOT_HOST).unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([
      homeTab,
      editedTab
    ])

    // 3. Renderer reload and render-process-gone during an active barrier clear it immediately and log.
    const lifecycle = installDesktopWindowRehydrationLifecycle(barrier)
    try {
      barrier.noteOwnershipChanges([
        { workspace: sharedBotIdentity, fromWindowKey: 'win-bot', toWindowKey: MAIN_WINDOW_KEY }
      ])
      expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)).toBe(true)
      mainEvent.emitWebContents('dom-ready')
      expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)).toBe(false)
      expect(logs.some((line) => line.includes('renderer-reload'))).toBe(true)

      barrier.noteOwnershipChanges([
        { workspace: sharedBotIdentity, fromWindowKey: 'win-bot', toWindowKey: MAIN_WINDOW_KEY }
      ])
      mainEvent.emitWebContents('render-process-gone')
      expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)).toBe(false)
      expect(logs.some((line) => line.includes('render-process-gone'))).toBe(true)
    } finally {
      lifecycle.dispose()
    }

    // 4. Even without an explicit release or reload, TTL expiry unblocks writes and shutdown checkpoints.
    barrier.noteOwnershipChanges([
      { workspace: sharedBotIdentity, fromWindowKey: 'win-bot', toWindowKey: MAIN_WINDOW_KEY }
    ])
    expect(barrier.isAwaitingRehydration(MAIN_WINDOW_KEY, sharedBotIdentity)).toBe(true)
    clock += 5_000
    expect(barrier.hasPendingRehydration(MAIN_WINDOW_KEY, SHARED_BOT_HOST)).toBe(false)
    expect(logs.some((line) => line.includes('expired'))).toBe(true)
  })

  it('persists popped-out browser tab window pages through shutdown checkpoints without main wiping them', async () => {
    const localWs = 'repo-main::/tmp/repo-main'
    const mainGroupId = '10000000-0000-4000-8000-000000000011'
    const popGroupId = '10000000-0000-4000-8000-000000000022'
    const poppedBrowserId = 'bw-popped'
    const page1 = makeBrowserPage(
      'page-popped-1',
      poppedBrowserId,
      localWs,
      'https://example.invalid/proof'
    )
    const page2 = makeBrowserPage(
      'page-popped-2',
      poppedBrowserId,
      localWs,
      'https://example.invalid/second'
    )
    const termTab = {
      id: 'term-main',
      ptyId: null,
      worktreeId: localWs,
      title: 'zsh',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 100
    }
    store = createStore()
    store.setWorkspaceSession(
      {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: { [localWs]: [termTab] },
        terminalLayoutsByTabId: {
          'term-main': {
            root: { type: 'leaf' as const, leafId: 'leaf-main' },
            activeLeafId: 'leaf-main',
            expandedLeafId: null
          }
        },
        browserTabsByWorktree: {
          [localWs]: [
            {
              ...makeBrowserTab(
                poppedBrowserId,
                localWs,
                'https://example.invalid/proof',
                'Rollback proof'
              ),
              activePageId: page1.id,
              pageIds: [page1.id, page2.id]
            }
          ]
        },
        browserPagesByWorkspace: { [poppedBrowserId]: [page1] },
        unifiedTabs: {
          [localWs]: [
            makeUnifiedTab('term-main', 'term-main', localWs, mainGroupId, 'terminal', 'zsh'),
            makeUnifiedTab(
              'tab-browser-popped',
              poppedBrowserId,
              localWs,
              popGroupId,
              'browser',
              'Rollback proof'
            )
          ]
        },
        tabGroups: {
          [localWs]: [
            makeGroup(mainGroupId, localWs, ['term-main']),
            makeGroup(popGroupId, localWs, ['tab-browser-popped'])
          ]
        },
        tabGroupLayouts: {
          [localWs]: {
            type: 'split' as const,
            direction: 'horizontal' as const,
            first: { type: 'leaf' as const, groupId: mainGroupId },
            second: { type: 'leaf' as const, groupId: popGroupId },
            ratio: 0.5
          }
        }
      },
      LOCAL_EXECUTION_HOST_ID
    )

    const checkpoint = createRendererShutdownCheckpointService(store, () => [], undefined, {
      ownerOf: () => MAIN_WINDOW_KEY,
      shareOf: (windowKey, ws) => {
        if (ws !== workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, localWs)) {
          return { kind: 'none' }
        }
        return windowKey === MAIN_WINDOW_KEY
          ? { kind: 'groups', groupIds: new Set([mainGroupId]) }
          : windowKey === 'win-tab'
            ? { kind: 'groups', groupIds: new Set([popGroupId]) }
            : { kind: 'none' }
      },
      updateWindowView: () => {},
      hasSecondaryClaims: () => true
    })

    // Main checkpoints with empty browserPagesByWorkspace: popped tab window's pages survive.
    const mainStage = checkpoint.stage(
      {
        sessions: [
          {
            hostId: LOCAL_EXECUTION_HOST_ID,
            state: { ...getDefaultWorkspaceSession(), browserPagesByWorkspace: {} }
          }
        ],
        ui: {}
      },
      MAIN_WINDOW_KEY,
      { windowKey: MAIN_WINDOW_KEY, windowKind: 'main', webContentsId: 101 }
    )
    expect(mainStage.staged).toEqual({ ok: true })
    expect(await mainStage.durable).toEqual({ ok: true })
    expect(
      store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).browserPagesByWorkspace?.[poppedBrowserId]
    ).toEqual([page1])

    // Pop-out tab window checkpoints with active and inactive pages: both persist cleanly.
    const tabStage = checkpoint.stage(
      {
        sessions: [
          {
            hostId: LOCAL_EXECUTION_HOST_ID,
            state: {
              ...getDefaultWorkspaceSession(),
              browserPagesByWorkspace: { [poppedBrowserId]: [page1, page2] }
            }
          }
        ],
        ui: {}
      },
      'win-tab',
      { windowKey: 'win-tab', windowKind: 'tab', webContentsId: 303 }
    )
    expect(tabStage.staged).toEqual({ ok: true })
    expect(await tabStage.durable).toEqual({ ok: true })
    expect(
      store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).browserPagesByWorkspace?.[poppedBrowserId]
    ).toEqual([page1, page2])
  })
})
