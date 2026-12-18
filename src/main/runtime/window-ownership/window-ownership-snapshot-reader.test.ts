import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity,
  type WorkspaceSplitWindow
} from '../../../shared/window-ownership/window-claims'
import {
  createWindowOwnershipSnapshotReader,
  ownerOfBrowserPageInSnapshot,
  ownerOfTabInSnapshot
} from '../../../shared/window-ownership/window-ownership-snapshot-reader'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import {
  hasNonMainWorkspaceOwners,
  ownerOfWorkspace,
  ownerOfWorkspaceBrowserPage,
  ownerOfWorkspaceTab,
  setWindowOwnershipReader
} from './window-ownership-reader'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!
const WS2 = `${REPO}::wt-second`
const WS2_ID = workspaceIdentityOf(HOST, WS2)

function createSplitFixture() {
  const ctx = testContext()
  const built = build(ctx, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    {
      type: 'openAgentSessionTab',
      workspace: WS,
      tabId: 'agent-chat-tab-v1-reopened',
      sessionId: 'sess-reopened',
      agent: 'codex'
    },
    {
      type: 'openBrowserTab',
      workspace: WS,
      tabId: 'tab-browser-stay',
      browserTabId: 'btab-stay',
      pageId: 'page-stay-1'
    },
    {
      type: 'openBrowserTab',
      workspace: WS,
      tabId: 'tab-browser-pop',
      browserTabId: 'btab-pop',
      pageId: 'page-pop-1'
    },
    {
      type: 'openBrowserPage',
      workspace: WS,
      browserTabId: 'btab-pop',
      pageId: 'page-pop-2'
    },
    { type: 'createTerminalTab', workspace: WS2 },
    {
      type: 'openBrowserTab',
      workspace: WS2,
      tabId: 'tab-ws2-browser',
      browserTabId: 'btab-ws2',
      pageId: 'page-ws2-1'
    }
  ])
  const [termStay, termPop] = [built.results[0]!.tabId!, built.results[1]!.tabId!]
  const ws2Term = built.results[6]!.tabId!
  let model: WorkspaceLayoutModel = built.model
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const keyOf = (ws: string): string => ws.slice(ws.indexOf('|') + 1)
  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: (request) => {
        live.add(request.windowKey)
        return true
      },
      waitUntilReady: async (key) => live.has(key),
      destroyWindow: (key) => live.delete(key),
      closeWindow: (key) => live.delete(key),
      focusWindow: () => true,
      requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: {
      movePtyToWindow: () => true,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: {
      publishOwnerChange: () => {},
      readWorkspace: (ws) => model.workspaces[keyOf(ws)],
      hasLayoutPartition: () => true,
      applyInCommit: async (ws, command, commit, visibility) => {
        const applied = applyLayoutCommand(model, command, { ...ctx, visibility })
        if (!applied.ok) {
          return { ok: false, code: applied.code }
        }
        if (applied.model === model) {
          return { ok: true, result: applied.result }
        }
        const committed = commit(applied.result, applied.model.workspaces[keyOf(ws)])
        if (!committed) {
          return { ok: false, code: 'group_set_changed' }
        }
        model = applied.model
        return { ok: true, result: applied.result }
      }
    },
    persistence: {
      setWindowPayload: () => {},
      clearWindowPayload: () => {}
    },
    catalog: {
      getMembershipInput: () => ({
        rows: [wt(WS, REPO), wt(WS2, REPO)]
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: (_hostId, key) => ({
        exists: key === WS || key === WS2,
        isArchived: false
      }),
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS }),
      getMainActiveRepoId: () => REPO
    }
  }
  const service = new WindowOwnershipService(ports)
  service.groups.resolveLayoutWorkspace = (key) => (key === WS2 ? WS2_ID : WS_ID)
  return { service, termStay, termPop, ws2Term }
}

describe('WindowOwnershipSnapshotReader', () => {
  it('matches WindowOwnershipService for workspaces, tabs, reopened agent sessions, and browser pages', async () => {
    const { service, termStay, termPop, ws2Term } = createSplitFixture()
    const reader = createWindowOwnershipSnapshotReader(service.claimsSnapshot())

    expect(reader.hasNonMainOwners()).toBe(false)
    expect(reader.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)
    expect(reader.groups.ownerOfTab(WS_ID, termPop)).toBe(MAIN_WINDOW_KEY)
    expect(reader.groups.ownerOfBrowserPage(WS_ID, 'page-pop-1')).toBe(MAIN_WINDOW_KEY)

    const ws2Claim = await service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS2 },
      'new-window',
      { cause: 'user' }
    )
    expect(ws2Claim).toMatchObject({ ok: true })
    const ws2Window = ws2Claim.ok ? ws2Claim.windowKey : ''

    const popTerminal = await service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: termPop },
      'new-window',
      { cause: 'user' }
    )
    expect(popTerminal.ok).toBe(true)
    const tabWin1 = popTerminal.ok ? popTerminal.windowKey : ''

    const moveChatAndBrowser = await service.groups.moveTabs(
      {
        hostId: HOST,
        workspaceKey: WS,
        tabIds: ['agent-chat-tab-v1-reopened', 'tab-browser-pop'],
        target: { windowKey: tabWin1 }
      },
      { cause: 'user' }
    )
    expect(moveChatAndBrowser).toMatchObject({ ok: true })

    const popWs2Browser = await service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS2, tabId: 'tab-ws2-browser' },
      'new-window',
      { cause: 'user' }
    )
    expect(popWs2Browser).toMatchObject({ ok: true })
    const tabWin2 = popWs2Browser.ok ? popWs2Browser.windowKey : ''

    const snapshot = service.claimsSnapshot()
    reader.update(snapshot)

    expect(reader.hasNonMainOwners()).toBe(true)
    expect(reader.claimsSnapshot()).toBe(snapshot)

    for (const ws of [WS_ID, WS2_ID]) {
      expect(reader.ownerOf(ws)).toBe(service.ownerOf(ws))
    }
    expect(reader.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)
    expect(reader.ownerOf(WS2_ID)).toBe(ws2Window)

    const tabChecks: [typeof WS_ID, string, string][] = [
      [WS_ID, termStay, MAIN_WINDOW_KEY],
      [WS_ID, termPop, tabWin1],
      [WS_ID, 'agent-chat-tab-v1-reopened', tabWin1],
      [WS_ID, 'agent-session:sess-reopened', tabWin1],
      [WS_ID, 'tab-browser-stay', MAIN_WINDOW_KEY],
      [WS_ID, 'tab-browser-pop', tabWin1],
      [WS_ID, 'unknown-tab', MAIN_WINDOW_KEY],
      [WS2_ID, ws2Term, ws2Window],
      [WS2_ID, 'tab-ws2-browser', tabWin2],
      [WS2_ID, 'unknown-ws2-tab', ws2Window]
    ]
    for (const [ws, tabId, expected] of tabChecks) {
      expect(service.groups.ownerOfTab(ws, tabId)).toBe(expected)
      expect(reader.groups.ownerOfTab(ws, tabId)).toBe(expected)
      expect(ownerOfTabInSnapshot(snapshot, ws, tabId)).toBe(expected)
    }

    const pageChecks: [typeof WS_ID, string, string][] = [
      [WS_ID, 'btab-stay', MAIN_WINDOW_KEY],
      [WS_ID, 'page-stay-1', MAIN_WINDOW_KEY],
      [WS_ID, 'btab-pop', tabWin1],
      [WS_ID, 'page-pop-1', tabWin1],
      [WS_ID, 'page-pop-2', tabWin1],
      [WS_ID, 'unknown-page', MAIN_WINDOW_KEY],
      [WS2_ID, 'btab-ws2', tabWin2],
      [WS2_ID, 'page-ws2-1', tabWin2],
      [WS2_ID, 'unknown-ws2-page', ws2Window]
    ]
    for (const [ws, pageId, expected] of pageChecks) {
      expect(service.groups.ownerOfBrowserPage(ws, pageId)).toBe(expected)
      expect(reader.groups.ownerOfBrowserPage(ws, pageId)).toBe(expected)
      expect(ownerOfBrowserPageInSnapshot(snapshot, ws, pageId)).toBe(expected)
    }

    expect(reader.groups.ownerOfPty('pty-1')).toBeUndefined()

    setWindowOwnershipReader(reader)
    try {
      expect(hasNonMainWorkspaceOwners()).toBe(true)
      expect(ownerOfWorkspace(WS2_ID)).toBe(ws2Window)
      expect(ownerOfWorkspaceTab(WS_ID, 'agent-session:sess-reopened')).toBe(tabWin1)
      expect(ownerOfWorkspaceBrowserPage(WS_ID, 'page-pop-2')).toBe(tabWin1)
      expect(ownerOfWorkspaceBrowserPage(WS2_ID, 'page-ws2-1')).toBe(tabWin2)
    } finally {
      setWindowOwnershipReader(null)
    }

    await service.release(tabWin1)
    await service.release(tabWin2)
    await service.release(ws2Window)
    reader.update(service.claimsSnapshot())

    expect(reader.hasNonMainOwners()).toBe(false)
    expect(reader.ownerOf(WS2_ID)).toBe(MAIN_WINDOW_KEY)
    expect(reader.groups.ownerOfTab(WS_ID, termPop)).toBe(MAIN_WINDOW_KEY)
    expect(reader.groups.ownerOfBrowserPage(WS_ID, 'page-pop-2')).toBe(MAIN_WINDOW_KEY)
  })

  it('indexes split workspaces once and serves lookups and no-op updates with zero split reads at N=100 and 10N=1000', () => {
    const buildInstrumentedSnapshot = (workspaceCount: number) => {
      let snapshotOwnerReads = 0
      let snapshotSplitReads = 0
      let splitWorkspaceReads = 0
      let splitIdReads = 0
      const workspaces: WorkspaceIdentity[] = []
      const ownerByWorkspace: Record<string, string> = {}
      const splitByWorkspace: Record<string, readonly WorkspaceSplitWindow[]> = {}

      const trackIds = (ids: readonly string[]): readonly string[] =>
        new Proxy(ids, {
          get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
              splitIdReads += 1
            }
            return Reflect.get(target, prop, receiver)
          }
        })

      for (let i = 0; i < workspaceCount; i += 1) {
        const ws = workspaceIdentityOf(HOST, `${REPO}::wt-scale-${i}`)
        workspaces.push(ws)
        ownerByWorkspace[ws] = `win-owner-${i}`
        const entries: readonly WorkspaceSplitWindow[] = [
          {
            windowKey: `win-split-${i}`,
            tabIds: trackIds([`tab-${i}`]),
            browserPageIds: trackIds([`page-${i}`])
          }
        ]
        Object.defineProperty(splitByWorkspace, ws, {
          enumerable: true,
          get() {
            splitWorkspaceReads += 1
            return entries
          }
        })
      }

      const snapshot: WindowOwnershipSnapshot = {
        get claims() {
          snapshotSplitReads += 1
          return []
        },
        get ownerByWorkspace() {
          snapshotOwnerReads += 1
          return ownerByWorkspace
        },
        get splitByWorkspace() {
          snapshotSplitReads += 1
          return splitByWorkspace
        }
      }

      return {
        snapshot,
        workspaces,
        counts: () => ({
          snapshotOwnerReads,
          snapshotSplitReads,
          splitWorkspaceReads,
          splitIdReads
        }),
        reset() {
          snapshotOwnerReads = 0
          snapshotSplitReads = 0
          splitWorkspaceReads = 0
          splitIdReads = 0
        }
      }
    }

    const measure = (workspaceCount: number) => {
      const first = buildInstrumentedSnapshot(workspaceCount)
      const reader = createWindowOwnershipSnapshotReader(first.snapshot)
      const buildWorkspaceReads = first.counts().splitWorkspaceReads
      const buildIdReads = first.counts().splitIdReads

      first.reset()
      for (let i = 0; i < 100; i += 1) {
        const idx = workspaceCount - 1 - i
        const ws = first.workspaces[idx]!
        expect(reader.ownerOf(ws)).toBe(`win-owner-${idx}`)
        expect(reader.groups.ownerOfTab(ws, `tab-${idx}`)).toBe(`win-split-${idx}`)
        expect(reader.groups.ownerOfBrowserPage(ws, `page-${idx}`)).toBe(`win-split-${idx}`)
      }
      const lookupSplitReads =
        first.counts().snapshotSplitReads + first.counts().splitWorkspaceReads
      const lookupIdReads = first.counts().splitIdReads

      first.reset()
      reader.update(first.snapshot)
      const noopReads =
        first.counts().snapshotOwnerReads +
        first.counts().snapshotSplitReads +
        first.counts().splitWorkspaceReads +
        first.counts().splitIdReads

      const next = buildInstrumentedSnapshot(workspaceCount)
      reader.update(next.snapshot)
      const updateWorkspaceReads = next.counts().splitWorkspaceReads
      const updateIdReads = next.counts().splitIdReads

      return {
        buildWorkspaceReads,
        buildIdReads,
        lookupSplitReads,
        lookupIdReads,
        noopReads,
        updateWorkspaceReads,
        updateIdReads
      }
    }

    expect(measure(100)).toEqual({
      buildWorkspaceReads: 100,
      buildIdReads: 200,
      lookupSplitReads: 0,
      lookupIdReads: 0,
      noopReads: 0,
      updateWorkspaceReads: 100,
      updateIdReads: 200
    })

    expect(measure(1000)).toEqual({
      buildWorkspaceReads: 1000,
      buildIdReads: 2000,
      lookupSplitReads: 0,
      lookupIdReads: 0,
      noopReads: 0,
      updateWorkspaceReads: 1000,
      updateIdReads: 2000
    })
  })
})
