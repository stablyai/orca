import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  _resetLayoutFramePositionForTests,
  afterLayoutFrame,
  beginLayoutFramePositions,
  noteLayoutFramePosition,
  REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS
} from '../frames/layout-frame-position'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  diffEditorFileId,
  ownedEditorFileId
} from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  handleServerLayoutReply,
  serverLayoutApplyFor,
  type ServerMoveDrawnTabs
} from './server-layout-apply'
import {
  isRemoteClientLayoutWorkspace,
  provideServerLayoutApplyRoutes
} from './server-layout-apply-routes'
import {
  isPureClientPairedPane,
  mainStartsPane
} from '@/components/terminal-pane/pty-connection/spawn/main-starts-pane'
import { useAppStore } from '@/store/index'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import * as layoutApplySend from '../commands/layout-apply-send'
import {
  recordPaneSleepThroughLayoutOwner,
  recordPaneWakeThroughLayoutOwner,
  recordSleepingRecordChangesThroughLayoutOwner
} from '@/store/terminals/sleep/terminal-sleep-layout-owner'
import type { ConnectPanePtySession } from '@/components/terminal-pane/pty-connection/connect-pane-pty-session'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const ENV = 'env-remote-1'
const ENV_OTHER = 'env-remote-2'
const WS_A = 'ws-a'
const WS_B = 'ws-b'
const WS_LOCAL = 'ws-local'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const HOST_TAB_1 = 'host-tab-1'
const HOST_TAB_2 = 'host-tab-2'
const WEB_TAB_1 = toWebTerminalSurfaceTabId(HOST_TAB_1)
const WEB_TAB_2 = toWebTerminalSurfaceTabId(HOST_TAB_2)

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
  vi.restoreAllMocks()
})

function publishedLayout(worktreeId: string, editorEntityId: string): PublishedWorkspaceLayout {
  return {
    worktreeId,
    tabs: [
      {
        id: HOST_TAB_1,
        kind: 'terminal',
        entityId: HOST_TAB_1,
        executionHostId: 'local',
        customTitle: null,
        color: null,
        createdAt: 1,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1 }]
        }
      },
      {
        id: HOST_TAB_2,
        kind: 'terminal',
        entityId: HOST_TAB_2,
        executionHostId: 'local',
        customTitle: null,
        color: null,
        createdAt: 2,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1 }]
        }
      },
      {
        id: editorEntityId,
        kind: 'editor',
        entityId: editorEntityId,
        executionHostId: 'local',
        customTitle: null,
        color: null,
        createdAt: 3
      }
    ],
    groups: [
      {
        id: 'group-1',
        tabIds: [HOST_TAB_1, HOST_TAB_2, editorEntityId]
      }
    ],
    groupLayout: { type: 'leaf', groupId: 'group-1' },
    editorFiles: [
      {
        filePath: '/repo/a.ts',
        relativePath: 'a.ts',
        language: 'typescript'
      }
    ],
    browserTabs: []
  }
}

function registerRoute(
  environmentId: string,
  workspaces: Record<
    string,
    {
      serverLayout?: PublishedWorkspaceLayout
      tabMap?: Record<string, string>
    }
  >
): void {
  cleanups.push(
    provideServerLayoutApplyRoutes(environmentId, (worktreeId) => {
      const entry = workspaces[worktreeId]
      if (!entry) {
        return null
      }
      const forward = entry.tabMap ?? {
        [WEB_TAB_1]: HOST_TAB_1,
        [WEB_TAB_2]: HOST_TAB_2
      }
      const reverse = Object.fromEntries(Object.entries(forward).map(([k, v]) => [v, k]))
      return {
        environmentId,
        holdsEmptyGroups: true,
        serverTabId: (desktopTabId) => forward[desktopTabId] ?? null,
        desktopTabId: (serverTabId) => reverse[serverTabId] ?? serverTabId,
        redraw: () => {},
        serverLayout: () => entry.serverLayout
      }
    })
  )
}

function desktopOwnBrowserDrawn(browserTabId: string, isDesktopOwn: boolean): ServerMoveDrawnTabs {
  const browserTab: BrowserWorkspace = {
    id: browserTabId,
    worktreeId: WS_A,
    url: 'https://example.com',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
  const page: BrowserPage = {
    id: 'page-1',
    workspaceId: browserTabId,
    worktreeId: WS_A,
    url: 'https://example.com',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: isDesktopOwn ? null : ENV
  }
  return {
    browserTabsByWorktree: { [WS_A]: [browserTab] },
    browserPagesByWorkspace: { [browserTabId]: [page] }
  }
}

function terminalTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'shell',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

describe('layout.remoteClient.v1 command routing, starts, and sleep ownership', () => {
  it('routes all 9 remoteClient commands with server-ID translation and rejects them on unrouted servers', () => {
    const desktopEditorA = ownedEditorFileId('/repo/a.ts', WS_A, ENV)
    const desktopEditorB = ownedEditorFileId('/repo/b.ts', WS_A, ENV)
    const desktopDiffA = diffEditorFileId(WS_A, 'unstaged', 'a.ts', ENV)
    const desktopDiffB = diffEditorFileId(WS_A, 'unstaged', 'b.ts', ENV)
    const desktopEditorTarget = ownedEditorFileId('/repo-b/b.ts', WS_B, ENV)
    const serverEditorTarget = ownedEditorFileId('/repo-b/b.ts', WS_B, undefined)

    // Legacy bare-path server entityId (/repo/a.ts) in WS_A verifies exact server entityId lookup.
    registerRoute(ENV, {
      [WS_A]: {
        serverLayout: publishedLayout(WS_A, '/repo/a.ts'),
        tabMap: {
          [WEB_TAB_1]: HOST_TAB_1,
          [WEB_TAB_2]: HOST_TAB_2,
          [desktopEditorA]: '/repo/a.ts'
        }
      },
      [WS_B]: {
        tabMap: {
          [desktopEditorTarget]: serverEditorTarget
        }
      }
    })
    registerRoute(ENV_OTHER, {
      [WS_B]: {}
    })

    // 1. moveTabs
    const movedTabs = serverLayoutApplyFor(ENV, WS_A, {
      type: 'moveTabs',
      toGroupId: 'group-1',
      moves: [
        { tabId: WEB_TAB_2, index: 0, afterTabId: null },
        { tabId: WEB_TAB_1, index: 1, afterTabId: WEB_TAB_2 }
      ]
    })
    expect(movedTabs?.command).toEqual({
      type: 'moveTabs',
      toGroupId: 'group-1',
      moves: [
        { tabId: HOST_TAB_2, index: 0, afterTabId: null },
        { tabId: HOST_TAB_1, index: 1, afterTabId: HOST_TAB_2 }
      ]
    })
    expect(
      serverLayoutApplyFor(ENV_OTHER, WS_A, {
        type: 'moveTabs',
        toGroupId: 'group-1',
        moves: [{ tabId: WEB_TAB_1, index: 0, afterTabId: null }]
      })
    ).toBeNull()

    // 2. renamePane
    const renamedPane = serverLayoutApplyFor(ENV, WS_A, {
      type: 'renamePane',
      tabId: WEB_TAB_1,
      leafId: LEAF_1,
      title: 'build shell'
    })
    expect(renamedPane?.command).toEqual({
      type: 'renamePane',
      tabId: HOST_TAB_1,
      leafId: LEAF_1,
      title: 'build shell'
    })
    expect(
      serverLayoutApplyFor(ENV_OTHER, WS_A, {
        type: 'renamePane',
        tabId: WEB_TAB_1,
        leafId: LEAF_1,
        title: 'old server'
      })
    ).toBeNull()

    // 3. renameEditorFiles (bare-path + diff + strips runtimeEnvironmentId)
    const renamedFiles = serverLayoutApplyFor(ENV, WS_A, {
      type: 'renameEditorFiles',
      renames: [
        {
          fileId: desktopEditorA,
          newFileId: desktopEditorB,
          record: {
            fromFilePath: '/repo/a.ts',
            file: {
              filePath: '/repo/b.ts',
              relativePath: 'b.ts',
              language: 'typescript',
              runtimeEnvironmentId: ENV
            }
          }
        },
        {
          fileId: desktopDiffA,
          newFileId: desktopDiffB
        }
      ]
    })
    expect(renamedFiles?.command).toEqual({
      type: 'renameEditorFiles',
      renames: [
        {
          fileId: '/repo/a.ts',
          newFileId: ownedEditorFileId('/repo/b.ts', WS_A, undefined),
          record: {
            fromFilePath: '/repo/a.ts',
            file: {
              filePath: '/repo/b.ts',
              relativePath: 'b.ts',
              language: 'typescript'
            }
          }
        },
        {
          fileId: `${WS_A}::diff::unstaged::a.ts`,
          newFileId: `${WS_A}::diff::unstaged::b.ts`
        }
      ]
    })

    // 4. moveTabToWorkspace (same server succeeds + reply translates tabId via toWorkspace; cross-host refused)
    const movedWorkspace = serverLayoutApplyFor(ENV, WS_A, {
      type: 'moveTabToWorkspace',
      toWorkspace: WS_B,
      groupId: 'group-b',
      tabs: [
        {
          tabId: desktopEditorA,
          newTabId: desktopEditorTarget,
          newEntityId: desktopEditorTarget
        }
      ],
      file: {
        filePath: '/repo-b/b.ts',
        relativePath: 'b.ts',
        language: 'typescript',
        runtimeEnvironmentId: ENV
      }
    })
    expect(movedWorkspace?.command).toEqual({
      type: 'moveTabToWorkspace',
      toWorkspace: WS_B,
      groupId: 'group-b',
      tabs: [
        {
          tabId: '/repo/a.ts',
          newTabId: serverEditorTarget,
          newEntityId: serverEditorTarget
        }
      ],
      file: {
        filePath: '/repo-b/b.ts',
        relativePath: 'b.ts',
        language: 'typescript'
      }
    })
    const appliedResults: unknown[] = []
    handleServerLayoutReply(
      movedWorkspace!,
      'moveTabToWorkspace',
      { ok: true, result: { tabId: serverEditorTarget } },
      {
        apply: (result) => appliedResults.push(result),
        asToday: () => {}
      }
    )
    expect(appliedResults).toEqual([{ tabId: desktopEditorTarget }])

    // Cross-host moveTabToWorkspace (toWorkspace not on ENV) returns null.
    expect(
      serverLayoutApplyFor(ENV, WS_A, {
        type: 'moveTabToWorkspace',
        toWorkspace: WS_LOCAL,
        groupId: 'group-local',
        tabs: [
          {
            tabId: desktopEditorA,
            newTabId: ownedEditorFileId('/local/b.ts', WS_LOCAL, undefined),
            newEntityId: ownedEditorFileId('/local/b.ts', WS_LOCAL, undefined)
          }
        ]
      })
    ).toBeNull()

    // 5. replaceTabContent & 6. setBrowserTabProfile (desktop-own only; server-hosted returns null)
    const ownBrowser = desktopOwnBrowserDrawn('br-own', true)
    const remoteBrowser = desktopOwnBrowserDrawn('br-remote', false)
    expect(
      serverLayoutApplyFor(
        ENV,
        WS_A,
        {
          type: 'replaceTabContent',
          replacement: {
            kind: 'browser-page',
            browserTabId: 'br-own',
            pageId: 'page-1',
            newPageId: 'page-2'
          }
        },
        ownBrowser
      )?.command
    ).toMatchObject({ type: 'replaceTabContent' })
    expect(
      serverLayoutApplyFor(
        ENV,
        WS_A,
        {
          type: 'replaceTabContent',
          replacement: {
            kind: 'browser-page',
            browserTabId: 'br-remote',
            pageId: 'page-1',
            newPageId: 'page-2'
          }
        },
        remoteBrowser
      )
    ).toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS_A,
        {
          type: 'setBrowserTabProfile',
          browserTabId: 'br-own',
          profileId: 'p1',
          sessionPartition: 'persist:p1'
        },
        ownBrowser
      )?.command
    ).toMatchObject({ type: 'setBrowserTabProfile', profileId: 'p1' })
    expect(
      serverLayoutApplyFor(
        ENV,
        WS_A,
        {
          type: 'setBrowserTabProfile',
          browserTabId: 'br-remote',
          profileId: 'p1',
          sessionPartition: 'persist:p1'
        },
        remoteBrowser
      )
    ).toBeNull()

    // 7. startPane, 8. restartPane, 9. wake (non-recordOnly only; recordOnly stays blocked)
    const desktopPaneKey = makePaneKey(WEB_TAB_1, LEAF_1)
    const serverPaneKey = makePaneKey(HOST_TAB_1, LEAF_1)
    expect(
      serverLayoutApplyFor(ENV, WS_A, {
        type: 'startPane',
        tabId: WEB_TAB_1,
        paneKey: desktopPaneKey
      })?.command
    ).toEqual({ type: 'startPane', tabId: HOST_TAB_1, paneKey: serverPaneKey })
    expect(
      serverLayoutApplyFor(ENV, WS_A, {
        type: 'restartPane',
        tabId: WEB_TAB_1,
        paneKey: desktopPaneKey
      })?.command
    ).toEqual({ type: 'restartPane', tabId: HOST_TAB_1, paneKey: serverPaneKey })
    expect(
      serverLayoutApplyFor(ENV, WS_A, {
        type: 'wake',
        tabId: WEB_TAB_1,
        paneKeys: [desktopPaneKey]
      })?.command
    ).toEqual({ type: 'wake', tabId: HOST_TAB_1, paneKeys: [serverPaneKey] })
    expect(
      serverLayoutApplyFor(ENV, WS_A, {
        type: 'wake',
        tabId: WEB_TAB_1,
        paneKeys: [desktopPaneKey],
        recordOnly: true
      })
    ).toBeNull()
    // Old server without layout.remoteClient.v1 refuses startPane/restartPane/wake.
    expect(
      serverLayoutApplyFor(ENV_OTHER, WS_A, {
        type: 'startPane',
        tabId: WEB_TAB_1,
        paneKey: desktopPaneKey
      })
    ).toBeNull()
  })

  it('enables mainStartsPane and isPureClientPairedPane for layout.remoteClient.v1 workspaces only', () => {
    registerRoute(ENV, { [WS_A]: {} })
    const store = createTestStore()
    vi.spyOn(useAppStore, 'getState').mockImplementation(() => store.getState())

    expect(isRemoteClientLayoutWorkspace(ENV, WS_A)).toBe(true)
    expect(isRemoteClientLayoutWorkspace(ENV_OTHER, WS_B)).toBe(false)

    // Minimal deps shape read by mainStartsPane/isPureClientPairedPane.
    const makeDeps = (worktreeId: string, tabId: string): ConnectPanePtySession['deps'] => {
      const partial = { worktreeId, tabId }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mainStartsPane only reads deps.worktreeId.
      return partial as ConnectPanePtySession['deps']
    }

    const pureSession = {
      deps: makeDeps(WS_A, WEB_TAB_1),
      cacheKey: makePaneKey(WEB_TAB_1, LEAF_1),
      runtimeEnvironmentId: ENV
    }
    const oldServerSession = {
      deps: makeDeps(WS_B, WEB_TAB_1),
      cacheKey: makePaneKey(WEB_TAB_1, LEAF_1),
      runtimeEnvironmentId: ENV_OTHER
    }
    const localSession = {
      deps: makeDeps(WS_LOCAL, 'local-tab-1'),
      cacheKey: makePaneKey('local-tab-1', LEAF_1),
      runtimeEnvironmentId: null
    }

    expect(mainStartsPane(pureSession)).toBe(true)
    expect(isPureClientPairedPane(pureSession)).toBe(true)

    expect(mainStartsPane(oldServerSession)).toBe(false)
    expect(isPureClientPairedPane(oldServerSession)).toBe(false)

    expect(mainStartsPane(localSession)).toBe(true)
    expect(isPureClientPairedPane(localSession)).toBe(false)
  })

  it('skips pure-client paired workspaces when following sleeping records while still mirroring local workspaces', () => {
    registerRoute(ENV, { [WS_A]: {} })
    const recordSpy = vi.spyOn(layoutApplySend, 'recordLayoutApply').mockImplementation(() => {})

    const remotePaneKey = makePaneKey(WEB_TAB_1, LEAF_1)
    const localPaneKey = makePaneKey('local-tab-1', LEAF_1)
    const makeRecord = (worktreeId: string, paneKey: string): SleepingAgentSessionRecord => ({
      paneKey,
      tabId: paneKey.split(':')[0]!,
      worktreeId,
      agent: 'claude',
      providerSession: { key: 'session_id', id: `sess-${worktreeId}` },
      prompt: 'resume',
      state: 'waiting',
      updatedAt: 1,
      capturedAt: 1
    })

    const state: Parameters<typeof recordSleepingRecordChangesThroughLayoutOwner>[0] = {
      worktreesByRepo: {
        'repo-remote': [
          {
            id: WS_A,
            repoId: 'repo-remote',
            hostId: `runtime:${ENV}`,
            runtimeOwnerEnvironmentId: ENV
          }
        ],
        'repo-local': [{ id: WS_LOCAL, repoId: 'repo-local' }]
      },
      runtimeEnvironments: [{ id: ENV }],
      tabsByWorktree: {
        [WS_A]: [terminalTab(WEB_TAB_1, WS_A)],
        [WS_LOCAL]: [terminalTab('local-tab-1', WS_LOCAL)]
      }
    }

    const remoteRecord = makeRecord(WS_A, remotePaneKey)
    const localRecord = makeRecord(WS_LOCAL, localPaneKey)

    recordSleepingRecordChangesThroughLayoutOwner(
      state,
      {},
      { [remotePaneKey]: remoteRecord, [localPaneKey]: localRecord }
    )
    expect(recordSpy).toHaveBeenCalledTimes(1)
    expect(recordSpy.mock.calls[0]?.[1]).toBe(WS_LOCAL)
    expect(recordSpy.mock.calls[0]?.[2]).toMatchObject({ type: 'sleep', recordOnly: true })

    recordSpy.mockClear()
    recordSleepingRecordChangesThroughLayoutOwner(
      state,
      { [remotePaneKey]: remoteRecord, [localPaneKey]: localRecord },
      {}
    )
    expect(recordSpy).toHaveBeenCalledTimes(1)
    expect(recordSpy.mock.calls[0]?.[1]).toBe(WS_LOCAL)
    expect(recordSpy.mock.calls[0]?.[2]).toMatchObject({ type: 'wake', recordOnly: true })

    // S2: desktop pane-level hibernation (non-recordOnly) routes translated sleep record to the pure-client server
    // so the pane marks sleeping and resumes on wake; recordOnly sleep and store-mirroring wake stay skipped.
    recordSpy.mockClear()
    recordPaneSleepThroughLayoutOwner(state, WS_A, { [remotePaneKey]: remoteRecord })
    expect(recordSpy).toHaveBeenCalledTimes(1)
    expect(recordSpy.mock.calls[0]?.[1]).toBe(WS_A)
    const routedSleep = serverLayoutApplyFor(ENV, WS_A, recordSpy.mock.calls[0]![2])
    expect(routedSleep?.command).toEqual({
      type: 'sleep',
      tabId: HOST_TAB_1,
      paneKeys: [`${HOST_TAB_1}:${LEAF_1}`],
      records: [{ ...remoteRecord, tabId: HOST_TAB_1, paneKey: `${HOST_TAB_1}:${LEAF_1}` }]
    })

    recordSpy.mockClear()
    recordPaneSleepThroughLayoutOwner(state, WS_A, { [remotePaneKey]: remoteRecord }, true)
    recordPaneWakeThroughLayoutOwner(state, WS_A, remotePaneKey)
    expect(recordSpy).not.toHaveBeenCalled()
    expect(
      serverLayoutApplyFor(ENV, WS_A, {
        type: 'sleep',
        tabId: WEB_TAB_1,
        paneKeys: [remotePaneKey],
        records: [remoteRecord],
        recordOnly: true
      })
    ).toBeNull()
  })

  it('routes split-workspace group commands through desktop main for S6/S7 claim joining on layout.remoteClient.v1 servers (S4)', () => {
    registerRoute(ENV, {
      [WS_A]: {
        tabMap: { [WEB_TAB_1]: HOST_TAB_1 }
      }
    })

    // Unsplit pure-client workspace still sends directly to the paired server with server tab IDs.
    const unsplit = serverLayoutApplyFor(ENV, WS_A, {
      type: 'splitGroup',
      tabId: WEB_TAB_1,
      besideGroupId: 'group-1',
      direction: 'right'
    })
    expect(unsplit?.viaDesktopMain).toBeUndefined()
    expect(unsplit?.command).toEqual({
      type: 'splitGroup',
      tabId: HOST_TAB_1,
      besideGroupId: 'group-1',
      direction: 'right'
    })

    // Once WS_A has a group claim (tab window), pure-client split/move commands route via desktop main
    // with desktop tab IDs so S6/S7 claim joining and quiesce run before forwarding to the server.
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-tab',
          claims: [
            {
              kind: 'group',
              hostId: toRuntimeExecutionHostId(ENV),
              workspaceKey: WS_A,
              groupId: 'g-pop'
            }
          ]
        }
      ],
      ownerByWorkspace: {}
    })
    try {
      const splitViaMain = serverLayoutApplyFor(ENV, WS_A, {
        type: 'splitGroup',
        tabId: WEB_TAB_1,
        besideGroupId: 'g-pop',
        direction: 'right'
      })
      expect(splitViaMain?.viaDesktopMain).toBe(true)
      expect(splitViaMain?.command).toEqual({
        type: 'splitGroup',
        tabId: WEB_TAB_1,
        besideGroupId: 'g-pop',
        direction: 'right'
      })

      const moveViaMain = serverLayoutApplyFor(ENV, WS_A, {
        type: 'moveTabs',
        toGroupId: 'g-pop',
        moves: [{ tabId: WEB_TAB_1, index: 0, afterTabId: null }]
      })
      expect(moveViaMain?.viaDesktopMain).toBe(true)

      // Unrouted servers never take the desktop-main split route.
      setWindowOwnershipSnapshot({
        claims: [
          {
            windowKey: 'win-tab',
            claims: [
              {
                kind: 'group',
                hostId: toRuntimeExecutionHostId(ENV_OTHER),
                workspaceKey: WS_A,
                groupId: 'g-pop'
              }
            ]
          }
        ],
        ownerByWorkspace: {}
      })
      const oldSplit = serverLayoutApplyFor(ENV_OTHER, WS_A, {
        type: 'splitGroup',
        tabId: WEB_TAB_1,
        besideGroupId: 'g-pop',
        direction: 'right'
      })
      expect(oldSplit).toBeNull()
    } finally {
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    }
  })

  it('waits on the server stream position for S4 replies and releases holds after the bounded timeout (M1)', () => {
    _resetLayoutFramePositionForTests()
    vi.useFakeTimers()
    try {
      beginLayoutFramePositions(ENV)
      noteLayoutFramePosition(3, ENV)

      const settled: string[] = []
      afterLayoutFrame(5, () => settled.push('arrived-5'), ENV)
      noteLayoutFramePosition(4, ENV)
      expect(settled).toEqual([])
      noteLayoutFramePosition(5, ENV)
      expect(settled).toEqual(['arrived-5'])

      // Missing server frameSeq never hangs tab holds forever: bounded timeout releases it.
      afterLayoutFrame(99, () => settled.push('timed-out-99'), ENV)
      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS - 1)
      expect(settled).toEqual(['arrived-5'])
      vi.advanceTimersByTime(1)
      expect(settled).toEqual(['arrived-5', 'timed-out-99'])
    } finally {
      _resetLayoutFramePositionForTests()
      vi.useRealTimers()
    }
  })

  it('translates moveTabs indices and anchors skipping desktop-only tabs in the drawn group', () => {
    registerRoute(ENV, {
      [WS_A]: {
        tabMap: {
          [WEB_TAB_1]: HOST_TAB_1,
          [WEB_TAB_2]: HOST_TAB_2
        }
      }
    })
    const drawn = {
      groupsByWorktree: {
        [WS_A]: [
          {
            id: 'group-1',
            worktreeId: WS_A,
            activeTabId: WEB_TAB_1,
            tabOrder: ['local-only-browser', WEB_TAB_1, WEB_TAB_2]
          }
        ]
      },
      unifiedTabsByWorktree: {
        [WS_A]: [
          makeUnifiedTab({
            id: 'local-only-browser',
            groupId: 'group-1',
            worktreeId: WS_A,
            contentType: 'browser'
          }),
          makeUnifiedTab({
            id: WEB_TAB_1,
            groupId: 'group-1',
            worktreeId: WS_A,
            contentType: 'terminal'
          }),
          makeUnifiedTab({
            id: WEB_TAB_2,
            groupId: 'group-1',
            worktreeId: WS_A,
            contentType: 'terminal'
          })
        ]
      }
    }
    // Move WEB_TAB_2 right after the desktop-only tab (desktop index 1 -> server index 0, anchor null),
    // then WEB_TAB_1 after WEB_TAB_2 (desktop index 2 -> server index 1, anchor HOST_TAB_2).
    const moved = serverLayoutApplyFor(
      ENV,
      WS_A,
      {
        type: 'moveTabs',
        toGroupId: 'group-1',
        moves: [
          { tabId: WEB_TAB_2, index: 1, afterTabId: 'local-only-browser' },
          { tabId: WEB_TAB_1, index: 2, afterTabId: WEB_TAB_2 }
        ]
      },
      drawn
    )
    expect(moved?.command).toEqual({
      type: 'moveTabs',
      toGroupId: 'group-1',
      moves: [
        { tabId: HOST_TAB_2, index: 0, afterTabId: null },
        { tabId: HOST_TAB_1, index: 1, afterTabId: HOST_TAB_2 }
      ]
    })
  })
})
