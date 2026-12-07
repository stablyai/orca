import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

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
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { Tab, TabGroup } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import type { BrowserWorkspace } from '../../../shared/browser/workspaces/browser-workspace-types'
import { rendererCrashBreadcrumbOrigin } from '../../../shared/crash-reporting/crash-breadcrumb-origin'
import { createRendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { recordRendererBreadcrumbFromRenderer } from '../../ipc/crash-reporting/crash-reporting-renderer-breadcrumbs'
import { registerSessionHandlers } from '../../ipc/session'
import { setActiveSink } from '../../observability/tracer'
import { runWithWindowWriteAttribution } from '../../observability/window-write-attribution'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../orca-runtime'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../window/app-window-registry'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import { fenceWindowSessionEntriesPatch } from './window-view-entries-fence'
import { fenceWindowSessionPatch } from './window-view-save-fence'
import { RuntimeSplitWorkspaces } from './runtime-split-workspace-layout'
import { WindowOwnershipService } from './window-ownership'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'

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
    store.setWorkspaceSession(initialSharedBotSession, SHARED_BOT_HOST)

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
      windowOwnership: {
        ready: Promise.resolve(),
        ownerOf: (ws: WorkspaceIdentity) => owners.get(ws) ?? MAIN_WINDOW_KEY,
        hasSecondaryClaims: () => true,
        getWindowView: () => ({ activeWorkspace: null, activeRepoId: null }),
        updateWindowView: () => {},
        groups: {
          ownerOfTab: (ws: WorkspaceIdentity) => owners.get(ws) ?? MAIN_WINDOW_KEY
        }
      },
      resolveWorkspaceIdentity: (key: string) =>
        key === SHARED_BOT_FOLDER
          ? workspaceIdentityOf(SHARED_BOT_HOST, key)
          : workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key),
      closeTerminalSurfaceFromRenderer: closeSurfaceMock
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the OrcaRuntimeService fields read by registerSessionHandlers.
    registerSessionHandlers(store, runtime as unknown as OrcaRuntimeService)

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

  it('rejects layout.apply from non-owning windows for both non-split and split workspaces and attributes writers in traces', async () => {
    const WS_OTHER = 'repo-a::/work/other-ws'
    const WS_ID = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS)
    const context = testContext()
    const built = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS_OTHER }
    ])
    const [tabA, tabB, tabOther] = [0, 1, 2].map((i) => built.results[i]!.tabId!)
    let model = built.model

    const live = new Set<string>([MAIN_WINDOW_KEY])
    const noopPorts = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipService({
      windows: {
        ...noopPorts.windows,
        isLive: (key) => live.has(key),
        isReady: (key) => live.has(key),
        openWindow: (req) => {
          live.add(req.windowKey)
          return true
        },
        waitUntilReady: async (key) => live.has(key),
        closeWindow: (key) => {
          live.delete(key)
        },
        destroyWindow: (key) => {
          live.delete(key)
        },
        focusWindow: () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        listRegisteredWindowKeys: () => [...live]
      },
      layout: {
        ...noopPorts.layout,
        readWorkspace: (ws) => model.workspaces[ws === WS_ID ? WS : WS_OTHER],
        applyInCommit: async (_ws, cmd, commit, visibility) => {
          const outcome = applyLayoutCommand(model, cmd, { ...context, visibility })
          if (!outcome.ok) {
            return outcome
          }
          model = outcome.model
          const layout = model.workspaces[_ws === WS_ID ? WS : WS_OTHER]
          if (layout) {
            commit(outcome.result, layout)
          }
          return { ok: true, result: outcome.result }
        }
      },
      catalog: {
        ...noopPorts.catalog,
        getMembershipInput: () => ({ rows: [wt(WS, 'repo-a'), wt(WS_OTHER, 'repo-a')] }),
        findWorkspaceRow: (_h, key) => ({
          exists: key === WS || key === WS_OTHER,
          isArchived: false
        }),
        hasProject: () => true
      }
    })

    // Pop out WS_OTHER into a secondary workspace window; WS stays owned by main.
    const claimed = await ownership.claim(
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_OTHER },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const secondaryWindowKey = claimed.windowKey
    registerWindow('main', MAIN_WINDOW_KEY, 101)
    registerWindow('workspace', secondaryWindowKey, 303)

    const appliedCommands: string[] = []
    const splitWorkspaces = new RuntimeSplitWorkspaces({
      ownership,
      sessionHostOf: () => LOCAL_EXECUTION_HOST_ID,
      readPartition: () => null,
      resolveWorkspace: (key) => workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key),
      apply: async (command, run) => {
        appliedCommands.push(command.type)
        if (command.type === 'renameTabs') {
          return { ok: true, result: {} }
        }
        const outcome = applyLayoutCommand(model, command, {
          ...context,
          visibility: run?.visibility
        })
        if (!outcome.ok) {
          return outcome
        }
        model = outcome.model
        return { ok: true, result: outcome.result }
      }
    })

    // Non-owner (secondaryWindowKey) tries to open/close tabs in main's non-split workspace WS -> rejected!
    const foreignOpen = await runWithWindowWriteAttribution(
      { windowKey: secondaryWindowKey, windowKind: 'workspace', webContentsId: 303 },
      () =>
        splitWorkspaces.applyClient(
          {
            type: 'openBrowserTab',
            workspace: WS,
            tabId: 'stale-browser-tab',
            browserTabId: 'stale-bw',
            pageId: 'stale-page'
          },
          secondaryWindowKey,
          undefined
        )
    )
    expect(foreignOpen).toEqual({ ok: false, code: 'window_not_owned' })

    const foreignClose = await splitWorkspaces.applyClient(
      { type: 'closeTabs', workspace: WS, tabIds: [tabA!] },
      secondaryWindowKey,
      undefined
    )
    expect(foreignClose).toEqual({ ok: false, code: 'window_not_owned' })

    // Main tries to mutate secondaryWindowKey's workspace WS_OTHER -> rejected!
    const mainForeignClose = await splitWorkspaces.applyClient(
      { type: 'closeTabs', workspace: WS_OTHER, tabIds: [tabOther!] },
      MAIN_WINDOW_KEY,
      undefined
    )
    expect(mainForeignClose).toEqual({ ok: false, code: 'window_not_owned' })

    // Cross-workspace move where one endpoint is not owned -> rejected!
    const foreignMove = await splitWorkspaces.applyClient(
      {
        type: 'moveTabToWorkspace',
        workspace: WS,
        toWorkspace: WS_OTHER,
        tabs: [{ tabId: tabA!, newTabId: 'moved-1', newEntityId: 'e-1' }],
        groupId: 'g-1'
      },
      MAIN_WINDOW_KEY,
      undefined
    )
    expect(foreignMove).toEqual({ ok: false, code: 'window_not_owned' })

    // Mixed renameTabs: only owned entries apply; foreign entries return untitled with window_not_owned.
    const mixedRename = await splitWorkspaces.applyClient(
      {
        type: 'renameTabs',
        kind: 'generated',
        renames: [
          { workspace: WS, tabId: tabA!, title: 'stale-from-secondary' },
          { workspace: WS_OTHER, tabId: tabOther!, title: 'owned-by-secondary' }
        ]
      },
      secondaryWindowKey,
      undefined
    )
    expect(mixedRename).toEqual({
      ok: true,
      result: {
        untitled: [{ workspace: WS, tabId: tabA!, code: 'window_not_owned' }]
      }
    })

    // Pop out tabB from WS into a tab window so WS becomes split; secondaryWindowKey (share=none) is STILL rejected!
    const tabClaim = await ownership.groups.claimTab(
      { kind: 'tab', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS, tabId: tabB! },
      'new-window',
      { cause: 'user' }
    )
    expect(tabClaim.ok).toBe(true)
    const thirdWindowOpen = await splitWorkspaces.applyClient(
      {
        type: 'openBrowserTab',
        workspace: WS,
        tabId: 'third-win-browser-tab',
        browserTabId: 'third-win-bw',
        pageId: 'third-win-page'
      },
      secondaryWindowKey,
      undefined
    )
    expect(thirdWindowOpen).toEqual({ ok: false, code: 'window_not_owned' })

    // Owner (main) can still close its own tabA, and it stays closed.
    const ownerClose = await splitWorkspaces.applyClient(
      { type: 'closeTabs', workspace: WS, tabIds: [tabA!] },
      MAIN_WINDOW_KEY,
      undefined
    )
    expect(ownerClose.ok).toBe(true)
    expect(model.workspaces[WS]!.tabs.some((t) => t.id === tabA)).toBe(false)

    // Verify rejected layout write spans carry the offending window's key, kind, and webContentsId.
    expect(
      traceRecords.some(
        (r) =>
          r.name === 'persistence.terminal-topology' &&
          r.attributes['topology.kind'] === 'apply_layout' &&
          r.attributes['topology.outcome'] === 'refused' &&
          r.attributes['topology.refusal'] === 'window_not_owned' &&
          r.attributes['window.key'] === secondaryWindowKey &&
          r.attributes['window.kind'] === 'workspace' &&
          r.attributes['renderer.webContentsId'] === 303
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

    store = createStore()
    store.setWorkspaceSession({
      ...stored,
      remoteSessionIdsByTabId: { 'tab-main': 'relay-main-live' },
      desktopRelayOwnerByTabId: { 'tab-main': 'relay-main-live' },
      desktopRelayAdoptionVersion: 1
    })
    registerWindow('main', MAIN_WINDOW_KEY, 101)
    const botEvent = registerWindow('bot', 'win-bot', 202)
    const relayRuntime = {
      windowOwnership: {
        ready: Promise.resolve(),
        ownerOf,
        hasSecondaryClaims: () => true,
        getWindowView: () => ({ activeWorkspace: null, activeRepoId: null }),
        updateWindowView: () => {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only windowOwnership for registerSessionHandlers relay test.
    registerSessionHandlers(store, relayRuntime as unknown as OrcaRuntimeService)

    await invokeIpc('session:apply-desktop-relays', botEvent, {
      version: 1,
      hosts: [
        {
          hostId: LOCAL_EXECUTION_HOST_ID,
          relayIdsByTabId: { 'tab-main': 'relay-hijacked' },
          removedTabIds: ['tab-main'],
          complete: true
        }
      ]
    })
    expect(store.getWorkspaceSession().remoteSessionIdsByTabId?.['tab-main']).toBe(
      'relay-main-live'
    )
  })

  it('attributes renderer bootstrap breadcrumbs to renderer webContentsId, windowKey, and windowKind in main traces', () => {
    const origin = rendererCrashBreadcrumbOrigin(202)
    recordRendererBreadcrumbFromRenderer(
      { name: 'renderer_bootstrap_started', data: { dev: false } },
      origin,
      { webContentsId: 202, windowKey: 'win-bot', windowKind: 'bot' }
    )

    const breadcrumbSpan = traceRecords.find(
      (r) =>
        r.name === 'renderer.breadcrumb' &&
        r.attributes['breadcrumb.name'] === 'renderer_bootstrap_started'
    )
    expect(breadcrumbSpan?.attributes).toMatchObject({
      kind: 'crash-breadcrumb',
      'breadcrumb.name': 'renderer_bootstrap_started',
      'breadcrumb.origin': 'renderer:202',
      'renderer.webContentsId': 202,
      'window.key': 'win-bot',
      'window.kind': 'bot'
    })
  })
})
