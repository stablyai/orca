import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedMobileClientTabSelections } from '#shared/orca-profiles/persisted-state-types'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../../orca-runtime'
import { createSessionTabsCensusBuffer } from '../../rpc/methods/session-tabs/session-tabs-inventory-census-buffer'
import { projectStructuredSessionTab } from './structured-session-tab-publication'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const NFD_DIR = 'ア\u30d5\u309aリ'
const NFC_DIR = 'ア\u30d7リ'
const NFC_WORKTREE = `repo-1::/v/${NFC_DIR}/task`
const NFD_WORKTREE = `repo-1::/v/${NFD_DIR}/task`
const LEAF = '11111111-1111-4111-8111-111111111111'
const TERMINAL_TAB = `tab::${LEAF}`
const SESSION_ID = 'sess-claude-1'

function rendererSnapshot(worktree: string): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree,
    publicationEpoch: 'renderer-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: TERMINAL_TAB,
    activeTabType: 'terminal',
    tabs: [
      {
        type: 'terminal',
        id: TERMINAL_TAB,
        parentTabId: 'tab',
        leafId: LEAF,
        ptyId: 'pty-1',
        title: 'zsh',
        isActive: true
      }
    ]
  }
}

function publishRendererGraph(runtime: OrcaRuntimeService, worktree: string): void {
  runtime.parts.graph.syncWindowGraph(1, {
    tabs: [
      {
        tabId: 'tab',
        worktreeId: worktree,
        title: 'zsh',
        activeLeafId: LEAF,
        layout: null
      }
    ],
    leaves: [
      {
        tabId: 'tab',
        worktreeId: worktree,
        leafId: LEAF,
        paneRuntimeId: 1,
        ptyId: 'pty-1',
        paneTitle: 'zsh'
      }
    ],
    mobileSessionTabs: [rendererSnapshot(worktree)]
  })
}

function createRuntime(
  connectionId?: string,
  initialPersistedSelections: PersistedMobileClientTabSelections = {},
  onPersistSelections?: (state: PersistedMobileClientTabSelections) => void
): OrcaRuntimeService {
  const repo = {
    id: 'repo-1',
    path: `/v/${NFC_DIR}`,
    displayName: NFC_DIR,
    badgeColor: '',
    addedAt: 0,
    ...(connectionId ? { connectionId } : {})
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepo: (id: string) => (id === repo.id ? repo : undefined),
      getRepos: () => [repo],
      parts: {
        mobileTabSelections: {
          getMobileClientTabSelections: () => initialPersistedSelections,
          setMobileClientTabSelections: (next: PersistedMobileClientTabSelections) =>
            onPersistSelections?.(next)
        }
      }
    })
  )
  runtime.parts.graph.attachWindow(1)
  return runtime
}

/** The runtime as its chat tab publisher sees it. */
const chatSurfaces = (
  runtime: OrcaRuntimeService
): Parameters<typeof projectStructuredSessionTab>[0] => ({
  mobileSessionTabsByWorktree: runtime.parts.tabs.mobileSessionTabsByWorktree,
  storeMobileSessionSnapshot: (...stored) =>
    runtime.parts.tabs.storeMobileSessionSnapshot(...stored),
  reopenClosedMobileSessionTab: (...tab) =>
    runtime.parts.tabEdits.reopenClosedMobileSessionTab(...tab),
  resolveLocalStructuredSessionSnapshotWorktreeId: (id) =>
    runtime.parts.chats.resolveLocalStructuredSessionSnapshotWorktreeId(id),
  hydrateHeadlessMobileSessionTabsFromWorkspaceSession: (...list) =>
    runtime.parts.tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...list)
})

describe('structured session snapshot worktree alias unification', () => {
  const realPlatform = process.platform
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  })

  it('keeps NFD and NFC worktrees as separate snapshots on linux, where they are different directories', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const projectNfdChat = (runtime: OrcaRuntimeService): void =>
      projectStructuredSessionTab(
        chatSurfaces(runtime),
        { workspaceId: NFD_WORKTREE, sessionId: SESSION_ID, agent: 'claude', activate: false },
        () => {}
      )
    const publishedFirst = createRuntime()
    publishRendererGraph(publishedFirst, NFC_WORKTREE)
    projectNfdChat(publishedFirst)
    const restoredFirst = createRuntime()
    projectNfdChat(restoredFirst)
    publishRendererGraph(restoredFirst, NFC_WORKTREE)

    for (const runtime of [publishedFirst, restoredFirst]) {
      const tabTypes = (id: string) =>
        runtime.parts.tabs.mobileSessionTabsByWorktree.get(id)?.tabs.map((tab) => tab.type)
      expect(tabTypes(NFC_WORKTREE)).toEqual(['terminal'])
      expect(tabTypes(NFD_WORKTREE)).toEqual(['agent-session'])
    }
  })

  it('merges a projected chat tab into the existing NFC renderer snapshot instead of splitting by NFD spelling', async () => {
    const runtime = createRuntime()
    publishRendererGraph(runtime, NFC_WORKTREE)

    projectStructuredSessionTab(
      chatSurfaces(runtime),
      {
        workspaceId: NFD_WORKTREE,
        sessionId: SESSION_ID,
        agent: 'claude',
        activate: false
      },
      () => {}
    )

    expect([...runtime.parts.tabs.mobileSessionTabsByWorktree.keys()]).toEqual([NFC_WORKTREE])

    const byNfc = await runtime.parts.tabs.listMobileSessionTabs(`id:${NFC_WORKTREE}`)
    const byNfd = await runtime.parts.tabs.listMobileSessionTabs(`id:${NFD_WORKTREE}`)
    expect(byNfc.worktree).toBe(NFC_WORKTREE)
    expect(byNfd.worktree).toBe(NFC_WORKTREE)
    expect(byNfc.tabs.map((tab) => tab.type)).toEqual(['terminal', 'agent-session'])
    expect(byNfd.tabs.map((tab) => tab.type)).toEqual(['terminal', 'agent-session'])

    const reopened = await runtime.parts.tabEdits.clientTabNavigation.reopenChat(
      NFD_WORKTREE,
      SESSION_ID,
      'phone-1'
    )
    expect(reopened).toBe(true)
  })

  it('absorbs a startup-restored NFD chat snapshot when the renderer publishes the NFC spelling and emits canonical before alias removal', async () => {
    const runtime = createRuntime()

    projectStructuredSessionTab(
      chatSurfaces(runtime),
      {
        workspaceId: NFD_WORKTREE,
        sessionId: SESSION_ID,
        agent: 'claude',
        activate: false
      },
      () => {}
    )
    expect([...runtime.parts.tabs.mobileSessionTabsByWorktree.keys()]).toEqual([NFD_WORKTREE])

    const wireEvents: { kind: string; worktree: string; delivery?: string }[] = []
    const unsubChanged = runtime.parts.tabs.onMobileSessionTabsChanged(
      (frame, _seq, delivery) => {
        const isRemoved = 'removed' in frame && frame.removed === true
        wireEvents.push({
          kind: isRemoved ? 'removed' : 'changed',
          worktree: frame.worktree,
          ...(delivery ? { delivery } : {})
        })
      },
      undefined,
      undefined,
      { scope: 'agent-sessions' }
    )
    try {
      publishRendererGraph(runtime, NFC_WORKTREE)
      await vi.waitFor(() => {
        expect(wireEvents).toEqual([
          { kind: 'changed', worktree: NFC_WORKTREE, delivery: 'reconciliation' },
          { kind: 'removed', worktree: NFD_WORKTREE }
        ])
      })
    } finally {
      unsubChanged()
    }

    const censusBuffer = createSessionTabsCensusBuffer()
    const canonicalClientFrame = {
      worktree: NFC_WORKTREE,
      publicationEpoch: 'renderer-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: `agent-session:${SESSION_ID}`,
      activeTabType: 'agent-session' as const,
      tabs: [
        {
          type: 'agent-session' as const,
          id: `agent-session:${SESSION_ID}`,
          sessionId: SESSION_ID,
          agent: 'claude' as const,
          title: 'Claude',
          isActive: true
        }
      ]
    }
    censusBuffer.add(canonicalClientFrame, 11, 1, 'reconciliation')
    censusBuffer.add(
      {
        worktree: NFD_WORKTREE,
        publicationEpoch: 'removed:1',
        snapshotVersion: 0,
        removed: true,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabs: []
      },
      12
    )
    censusBuffer.add({ ...canonicalClientFrame, snapshotVersion: 2 }, 13, 1)
    expect(
      censusBuffer.takeSortedAfter(10).map((entry) => ({
        worktree: entry.snapshot.worktree,
        seq: entry.changeSequence,
        delivery: entry.delivery
      }))
    ).toEqual([
      { worktree: NFC_WORKTREE, seq: 11, delivery: 'reconciliation' },
      { worktree: NFD_WORKTREE, seq: 12, delivery: undefined },
      { worktree: NFC_WORKTREE, seq: 13, delivery: undefined }
    ])

    expect([...runtime.parts.tabs.mobileSessionTabsByWorktree.keys()]).toEqual([NFC_WORKTREE])
    const listed = await runtime.parts.tabs.listMobileSessionTabs(`id:${NFC_WORKTREE}`)
    expect(listed.tabs.map((tab) => tab.type)).toEqual(['agent-session', 'terminal'])
    const byNfd = await runtime.parts.tabs.listMobileSessionTabs(`id:${NFD_WORKTREE}`)
    expect(byNfd.worktree).toBe(NFC_WORKTREE)
    expect(byNfd.tabs.map((tab) => tab.type)).toEqual(['agent-session', 'terminal'])
  })

  it('never merges a local structured chat tab into an SSH workspace snapshot with an equivalent path', () => {
    const runtime = createRuntime('ssh-box')
    publishRendererGraph(runtime, NFC_WORKTREE)

    projectStructuredSessionTab(
      chatSurfaces(runtime),
      {
        workspaceId: NFD_WORKTREE,
        sessionId: SESSION_ID,
        agent: 'claude',
        activate: false
      },
      () => {}
    )

    expect([...runtime.parts.tabs.mobileSessionTabsByWorktree.keys()].sort()).toEqual(
      [NFC_WORKTREE, NFD_WORKTREE].sort()
    )
    expect(
      runtime.parts.tabs.mobileSessionTabsByWorktree.get(NFC_WORKTREE)?.tabs.map((t) => t.type)
    ).toEqual(['terminal'])
    expect(
      runtime.parts.tabs.mobileSessionTabsByWorktree.get(NFD_WORKTREE)?.tabs.map((t) => t.type)
    ).toEqual(['agent-session'])
  })
})
