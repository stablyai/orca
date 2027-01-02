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
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { startOfLocalDay } from '#shared/automations/scheduling/automation-cron-occurrence'
import type { BrowserHistoryEdit } from '#shared/workspace-session/browser-history-edit'
import { normalizeBrowserHistoryEntries } from '#shared/workspace-session/workspace-session-browser-history'
import { wt } from '#shared/window-ownership/window-ownership.test-fixture'
import { createRendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { setFullWindowBroadcaster } from '../../host/full-window-broadcast-port'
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
    vi.useRealTimers()
    setActiveSink(null)
    setFullWindowBroadcaster(null)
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
    store.parts.sessionSnapshots.setWorkspaceSession(prePopOutSession, SHARED_BOT_HOST)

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
      parts: {
        window: { windowOwnership: ownership },
        catalog: {
          resolveWorkspaceIdentity: (key: string) =>
            key === SHARED_BOT_FOLDER
              ? workspaceIdentityOf(SHARED_BOT_HOST, key)
              : workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key)
        },
        layout: { remoteServerLayouts: new RemoteServerLayoutManager(() => ({ kind: 'all' })) },
        tabClose: { closeTerminalSurfaceFromRenderer: async () => {} }
      }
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

  async function createHistoryHandoffHarness(
    initial: Parameters<Store['parts']['sessionSnapshots']['patchWorkspaceSession']>[0]
  ) {
    store = createStore()
    store.parts.sessionSnapshots.patchWorkspaceSession(initial)
    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    const ports = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipService({
      ...ports,
      windows: {
        ...ports.windows,
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: ({ windowKey }) => Boolean(liveWindows.add(windowKey)),
        waitUntilReady: async () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} })
      },
      catalog: {
        ...ports.catalog,
        // The history is saved on this computer only, also for a workspace on another host.
        getMembershipInput: () => ({
          rows: [wt(SHARED_BOT_FOLDER, 'folder-group:bots', { hostId: SHARED_BOT_HOST })]
        })
      }
    })
    const runtime = {
      parts: {
        window: { windowOwnership: ownership },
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
    const edits: BrowserHistoryEdit[] = []
    setFullWindowBroadcaster((_fallback, _channel, edit) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session handlers only broadcast history edits.
      edits.push(edit as BrowserHistoryEdit)
      return 1
    })
    const main = registerWindow('main', MAIN_WINDOW_KEY, 501)
    const claimed = await ownership.claim(
      { kind: 'workspace', hostId: SHARED_BOT_HOST, workspaceKey: SHARED_BOT_FOLDER },
      'new-window',
      { cause: 'user' }
    )
    if (!claimed.ok) {
      throw new Error('expected the workspace to open in a new window')
    }
    const other = registerWindow('workspace', claimed.windowKey, 502)
    return { ownership, edits, main, other, secondWindowKey: claimed.windowKey }
  }

  const makeVisit = (name: string, lastVisitedAt: number) => {
    const url = `https://docs.test/${name}`
    return { url, normalizedUrl: url, title: name, lastVisitedAt, visitCount: 1 }
  }
  const makeDoc = (filePath: string, lastVisitedAt: number) => ({
    docLocation: { kind: 'workspace-doc' as const, worktreeId: SHARED_BOT_FOLDER, filePath },
    title: filePath,
    lastVisitedAt,
    visitCount: 1
  })

  it("hands a closed window's browsing history to main before main alone saves over it", async () => {
    const readme = makeDoc('README.md', 40)
    const own = makeVisit('own', 10)
    const { ownership, edits, main, other, secondWindowKey } = await createHistoryHandoffHarness({
      browserUrlHistory: [own]
    })
    await invokeIpc('session:patch', other, {
      browserUrlHistory: [makeVisit('removed', 30), makeVisit('kept', 20), own],
      workspaceDocHistory: [readme]
    })
    const removed = { id: 'one', at: 50, normalizedUrl: 'https://docs.test/removed' }
    await invokeIpc('session:edit-browser-history', main, { removed })

    edits.length = 0
    expect(await ownership.handleWindowClosing(secondWindowKey, null)).toBe(true)
    await invokeIpc('session:get', main, SHARED_BOT_HOST)
    // Main merges what it was handed, then saves its whole list as the only window.
    const handed = edits.flatMap((edit) => ('restored' in edit ? [edit.restored] : []))
    await invokeIpc('session:patch', main, {
      browserUrlHistory: normalizeBrowserHistoryEntries([
        makeVisit('later', 60),
        own,
        ...handed.flatMap((rows) => rows.browserUrlHistory)
      ]),
      workspaceDocHistory: handed.flatMap((rows) => rows.workspaceDocHistory)
    })

    const saved = store.getWorkspaceSession()
    expect(saved.browserUrlHistory?.map(({ title }) => title)).toEqual(['later', 'kept', 'own'])
    expect(saved.workspaceDocHistory).toEqual([readme])
  })

  it('does not bring back future-dated cleared history when the clock is set back and the last second window closes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const tTodayStart = startOfLocalDay(Date.UTC(2027, 0, 2, 14, 0, 0))
    const tNow = tTodayStart + 14 * 60 * 60 * 1000
    const tAhead = tNow + 30 * 60 * 1000
    const tSmallSkewAhead = tNow + 10_000
    const tPostClear = tNow + 15_000

    // Record visits while the clock is ahead (10s NTP skew and 30m ahead), then set it back.
    vi.setSystemTime(tAhead)
    const futureUrl = makeVisit('future-url', tAhead)
    const skewUrl = makeVisit('skew-url', tSmallSkewAhead)
    const singleUrl = makeVisit('single-url', tAhead)
    const importedFutureUrl = makeVisit('imported-future', tAhead)
    const futureDoc = makeDoc('FUTURE.md', tAhead)
    const skewDoc = makeDoc('SKEW.md', tSmallSkewAhead)
    const singleDoc = makeDoc('SINGLE.md', tAhead)
    const { ownership, edits, main, other, secondWindowKey } = await createHistoryHandoffHarness({
      browserUrlHistory: [
        futureUrl,
        singleUrl,
        skewUrl,
        makeVisit('before-hour', tNow - 90 * 60 * 1000),
        makeVisit('yesterday', tTodayStart - 4 * 60 * 60 * 1000)
      ],
      workspaceDocHistory: [
        futureDoc,
        singleDoc,
        skewDoc,
        makeDoc('EARLIER.md', tNow - 90 * 60 * 1000),
        makeDoc('YESTERDAY.md', tTodayStart - 4 * 60 * 60 * 1000)
      ]
    })
    await invokeIpc('session:get', main, SHARED_BOT_HOST)
    await invokeIpc('session:get', other, SHARED_BOT_HOST)
    const edit = (sender: unknown, payload: unknown) =>
      invokeIpc('session:edit-browser-history', sender, payload)
    await edit(main, {
      removed: { id: 'seed-recent', normalizedUrl: 'https://docs.test/seed', at: tAhead - 1000 }
    })
    await edit(other, {
      imported: [[importedFutureUrl.normalizedUrl, importedFutureUrl.lastVisitedAt]]
    })
    await invokeIpc('session:patch', other, { browserUrlHistory: [importedFutureUrl] })

    vi.setSystemTime(tNow)
    const saved = () => {
      const s = store.getWorkspaceSession()
      return {
        urls: s.browserUrlHistory?.map(({ title }) => title),
        docs: s.workspaceDocHistory?.map(({ title }) => title)
      }
    }
    const allKept = {
      urls: ['future-url', 'imported-future', 'skew-url', 'before-hour', 'yesterday'],
      docs: ['FUTURE.md', 'SKEW.md', 'EARLIER.md', 'YESTERDAY.md']
    }

    // Single-row deletes drop future-dated URL and workspace doc entries even on a peer's late save.
    await edit(main, {
      removed: { id: 'del-url', at: tNow, normalizedUrl: singleUrl.normalizedUrl }
    })
    await edit(main, { removed: { id: 'del-doc', at: tNow, docLocation: singleDoc.docLocation } })
    await invokeIpc('session:patch', other, {
      browserUrlHistory: [singleUrl],
      workspaceDocHistory: [singleDoc]
    })
    expect(saved()).toEqual(allKept)

    // Clear "Last hour" drops future-dated rows; Undo restores them.
    await edit(main, { removed: { id: 'clear-hour', at: tNow, since: tNow - 60 * 60 * 1000 } })
    expect(saved()).toEqual({
      urls: ['before-hour', 'yesterday'],
      docs: ['EARLIER.md', 'YESTERDAY.md']
    })
    await edit(main, {
      restored: {
        removalId: 'clear-hour',
        browserUrlHistory: [futureUrl, skewUrl],
        workspaceDocHistory: [futureDoc, skewDoc]
      }
    })
    expect(saved()).toEqual(allKept)

    // Clear "Today" keeps yesterday's rows; Clear "All time" replaces Undo and empties everything.
    await edit(main, { removed: { id: 'clear-today', at: tNow, since: tTodayStart } })
    expect(saved()).toEqual({ urls: ['yesterday'], docs: ['YESTERDAY.md'] })
    await edit(main, { removed: { id: 'clear-all', at: tNow, since: 0 } })
    expect(saved()).toEqual({ urls: [], docs: [] })

    // Pending future-dated import from an awaiting peer still belongs to the Clear.
    const lateImported = makeVisit('late-imported-future', tAhead)
    await edit(other, { imported: [[lateImported.normalizedUrl, lateImported.lastVisitedAt]] })

    // After the clock catches up past tSmallSkewAhead (+15s > +10s), peer's late save must still
    // drop both future-dated and caught-up dropped rows while keeping genuine post-clear visits.
    vi.setSystemTime(tPostClear)
    await invokeIpc('session:patch', other, {
      browserUrlHistory: [
        futureUrl,
        skewUrl,
        importedFutureUrl,
        lateImported,
        makeVisit('post-clear', tPostClear)
      ],
      workspaceDocHistory: [futureDoc, skewDoc, makeDoc('POST_CLEAR.md', tPostClear)]
    })

    // Closing the last secondary window hands only post-clear visits to main.
    edits.length = 0
    expect(await ownership.handleWindowClosing(secondWindowKey, null)).toBe(true)
    const handed = edits.flatMap((e) => ('restored' in e ? [e.restored] : []))
    expect(handed).toHaveLength(1)
    expect(handed[0]?.browserUrlHistory.map(({ title }) => title)).toEqual(['post-clear'])
    expect(handed[0]?.workspaceDocHistory.map(({ title }) => title)).toEqual(['POST_CLEAR.md'])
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
    store.parts.sessionSnapshots.setWorkspaceSession(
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
