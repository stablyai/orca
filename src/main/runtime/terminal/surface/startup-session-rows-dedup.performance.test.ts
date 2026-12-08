// Perf contract (scale-audit A.1 follow-up):
// 1. Cold startup syncWindowGraph + StructuredAgentSessionHost attachment + first session save
//    must fire session_rows.full_refresh at most once (not 2-3x) and must not re-project all
//    chat workspaces when the initial null -> store attachment has no record for them.
// 2. MainOwnedSessionRows.refresh and storeMobileSessionSnapshot/withMainOrder must share one
//    lastSessionTabsOf projection even when `shown` is present, with bit-for-bit identical output
//    to a fresh full recompute.
// 3. decodeCpuProfile / summarizeCpuProfile must not attribute timeDeltas[0] (Profiler.start
//    lead-in before samples[0]) to whichever frame sample 0 happens to catch.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import { LayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import * as sessionTabsProjection from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { MainRowStatusMembersCollector } from '../../session-graph/main-row-status-members'
import type { RendererStatusMember } from '../../session-graph/renderer-status-replica'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import * as layoutCacheOracleGate from './layout-cache-oracle-gate'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeUuid(prefix: string, index: number): string {
  const hex = index.toString(16).padStart(12, '0')
  return `${prefix}-0000-4000-8000-${hex}`
}

function buildMultiChatSession(workspaceCount: number): {
  session: WorkspaceSessionState
  worktreeIds: string[]
  chatSessionIds: string[]
} {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {},
    activeTabTypeByWorktree: {}
  }
  const worktreeIds: string[] = []
  const chatSessionIds: string[] = []
  for (let i = 0; i < workspaceCount; i += 1) {
    const wtId = `repo-1::/tmp/startup-dedup/wt-${i}`
    const groupId = makeUuid('10000000', i + 1)
    const termTabId = makeUuid('20000000', i + 1)
    const leafId = makeUuid('30000000', i + 1)
    const chatSessionId = makeUuid('40000000', i + 1)
    worktreeIds.push(wtId)
    chatSessionIds.push(chatSessionId)
    session.tabsByWorktree[wtId] = [
      {
        id: termTabId,
        worktreeId: wtId,
        title: `Terminal ${i}`,
        defaultTitle: `Terminal ${i}`,
        customTitle: null,
        color: null,
        ptyId: null,
        sortOrder: 0,
        createdAt: i + 1
      }
    ]
    session.terminalLayoutsByTabId[termTabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null
    }
    session.unifiedTabs![wtId] = [
      {
        id: termTabId,
        entityId: termTabId,
        groupId,
        worktreeId: wtId,
        contentType: 'terminal',
        label: `Terminal ${i}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: i + 1
      },
      {
        id: chatSessionId,
        entityId: chatSessionId,
        groupId,
        worktreeId: wtId,
        contentType: 'agent-session',
        agentSessionAgent: i % 2 === 0 ? 'claude' : 'codex',
        label: `Agent chat — wt-${i}`,
        customLabel: null,
        color: null,
        sortOrder: 1,
        createdAt: i + 2
      }
    ]
    session.tabGroups![wtId] = [
      {
        id: groupId,
        worktreeId: wtId,
        activeTabId: termTabId,
        tabOrder: [termTabId, chatSessionId],
        recentTabIds: [termTabId]
      }
    ]
    session.tabGroupLayouts![wtId] = { type: 'leaf', groupId }
    session.activeGroupIdByWorktree![wtId] = groupId
    session.activeTabIdByWorktree![wtId] = termTabId
    session.activeTabTypeByWorktree![wtId] = 'terminal'
  }
  return { session, worktreeIds, chatSessionIds }
}

describe('startup session rows deduplication and CPU profile sample-0 contract', () => {
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await closeTestStores()
    vi.restoreAllMocks()
  })

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'fires session_rows.full_refresh once across cold syncWindowGraph, host attach, and first session write while matching full recompute',
    async () => {
      const workspaceCount = 200
      const tmpDir = mkdtempSync(join(tmpdir(), 'orca-startup-rows-dedup-'))
      try {
        const { session, worktreeIds, chatSessionIds } = buildMultiChatSession(workspaceCount)
        const state = getDefaultPersistedState(tmpDir)
        state.repos.push(makeRepo({ id: 'repo-1', path: '/tmp/startup-dedup/repo-1' }))
        state.workspaceSession = session
        const dataFile = join(tmpDir, 'orca-data.json')
        writeFileSync(dataFile, JSON.stringify(state))

        setStructuredAgentSessionHost(null)
        const store = createSqliteTestStore(Store, { dataFile })
        const runtime = new OrcaRuntimeService(store)
        const projectSpy = vi.spyOn(sessionTabsProjection, 'projectSessionTabs')
        const refreshSpy = vi.spyOn(MainOwnedSessionRows.prototype, 'refresh')
        resetLayoutFallbackCounters()

        // 1. Cold window graph sync seeds all 200 workspaces once; queued start microtask must not re-scan.
        const firstWt = worktreeIds[0]!
        const firstGroupId = session.activeGroupIdByWorktree![firstWt]!
        await runtime.syncWindowGraph(1, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-startup-1',
          viewByWorkspace: {
            [firstWt]: {
              activeGroupId: firstGroupId,
              activeTabByGroup: { [firstGroupId]: session.tabsByWorktree[firstWt]![0]!.id }
            }
          }
        })
        await flushMicrotasks()

        expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(1)
        expect(refreshSpy).toHaveBeenCalledTimes(1)
        expect(projectSpy.mock.calls.length).toBe(workspaceCount)

        // 2. StructuredAgentSessionHost attaches after initial seed (2 real records, 198 absent).
        const recordedIdxA = 5
        const recordedIdxB = 10
        const recordedSessionA = chatSessionIds[recordedIdxA]!
        const recordedSessionB = chatSessionIds[recordedIdxB]!
        const conversations = new Map<
          string,
          {
            sessionId: string
            provider: 'claude' | 'codex'
            location: { executionHostId: ExecutionHostId; workspaceId: string }
            conversationName?: string
            conversationNameSource?: 'user'
            forkedFrom?: string
          }
        >([
          [
            recordedSessionA,
            {
              sessionId: recordedSessionA,
              provider: 'codex',
              location: {
                executionHostId: LOCAL_EXECUTION_HOST_ID,
                workspaceId: worktreeIds[recordedIdxA]!
              },
              conversationName: 'User Renamed Chat',
              conversationNameSource: 'user'
            }
          ],
          [
            recordedSessionB,
            {
              sessionId: recordedSessionB,
              provider: 'claude',
              location: {
                executionHostId: LOCAL_EXECUTION_HOST_ID,
                workspaceId: worktreeIds[recordedIdxB]!
              },
              forkedFrom: 'parent-chat'
            }
          ]
        ])
        setStructuredAgentSessionHost(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only needs getSessionTabId and deps.store.getConversation/getRecord for title publication.
          {
            getSessionTabId: () => null,
            deps: {
              store: {
                getConversation: (id: string) => conversations.get(id) ?? null,
                getRecord: (id: string) => conversations.get(id) ?? null
              }
            }
          } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
        )

        // 3. First window save triggers onWorkspaceSessionWritten -> refreshSavedConversationTitles.
        projectSpy.mockClear()
        const updatedBeforeMicrotask: { worktree: string; title: string; forked?: boolean }[] = []
        const origStore = runtime.storeMobileSessionSnapshot.bind(runtime)
        vi.spyOn(runtime, 'storeMobileSessionSnapshot').mockImplementation(
          (workspaceId, snapshot, projectedOrder) => {
            const stored = origStore(workspaceId, snapshot, projectedOrder)
            const chat = stored.tabs.find((t) => t.type === 'agent-session')
            if (chat?.type === 'agent-session') {
              updatedBeforeMicrotask.push({
                worktree: stored.worktree,
                title: chat.title,
                ...(chat.forked ? { forked: true } : {})
              })
            }
            return stored
          }
        )

        store.patchWorkspaceSession(
          {
            lastVisitedAtByWorktreeId: {
              ...store.getWorkspaceSession().lastVisitedAtByWorktreeId,
              [firstWt]: 999_999
            }
          },
          LOCAL_EXECUTION_HOST_ID,
          { workspaces: new Set([firstWt]) }
        )

        // Real records in nameStore still received their title/fork updates immediately; unrecorded 198 were skipped.
        expect(updatedBeforeMicrotask).toEqual([
          { worktree: worktreeIds[recordedIdxA], title: 'User Renamed Chat' },
          { worktree: worktreeIds[recordedIdxB], title: 'Claude Chat', forked: true }
        ])

        await flushMicrotasks()

        // No second session_rows.full_refresh and only the handful of touched workspaces were re-projected.
        expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(1)
        expect(projectSpy.mock.calls.length).toBeLessThanOrEqual(8)

        // Full-recompute oracle: every unrecorded chat workspace kept its saved label unchanged.
        for (let i = 0; i < workspaceCount; i += 1) {
          const stored = runtime.mobileSessionTabsByWorktree.get(worktreeIds[i]!)
          expect(stored).toBeDefined()
          const chatTab = stored?.tabs.find((tab) => tab.type === 'agent-session')
          expect(chatTab?.type).toBe('agent-session')
          expect(chatTab?.title).toBe(`Agent chat — wt-${i}`)
        }
      } finally {
        await closeTestStores()
        rmSync(tmpDir, { recursive: true, force: true })
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'shares projected order between MainOwnedSessionRows.refresh and withMainOrder when shown is present, matching full recompute',
    async () => {
      const wtId = 'repo-1::/tmp/shared-proj/wt-0'
      const groupA = makeUuid('50000000', 1)
      const groupB = makeUuid('50000000', 2)
      const tab1 = makeUuid('60000000', 1)
      const tab2 = makeUuid('60000000', 2)
      const tab3 = makeUuid('60000000', 3)
      const leaf1 = makeUuid('70000000', 1)
      const leaf2 = makeUuid('70000000', 2)
      const leaf3 = makeUuid('70000000', 3)

      let session: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [wtId]: [
            {
              id: tab1,
              worktreeId: wtId,
              title: 'One',
              customTitle: null,
              color: null,
              ptyId: null,
              sortOrder: 0,
              createdAt: 1
            },
            {
              id: tab2,
              worktreeId: wtId,
              title: 'Two',
              customTitle: null,
              color: null,
              ptyId: null,
              sortOrder: 1,
              createdAt: 2
            },
            {
              id: tab3,
              worktreeId: wtId,
              title: 'Three',
              customTitle: null,
              color: null,
              ptyId: null,
              sortOrder: 2,
              createdAt: 3
            }
          ]
        },
        terminalLayoutsByTabId: {
          [tab1]: {
            root: { type: 'leaf', leafId: leaf1 },
            activeLeafId: leaf1,
            expandedLeafId: null
          },
          [tab2]: {
            root: { type: 'leaf', leafId: leaf2 },
            activeLeafId: leaf2,
            expandedLeafId: null
          },
          [tab3]: {
            root: { type: 'leaf', leafId: leaf3 },
            activeLeafId: leaf3,
            expandedLeafId: null
          }
        },
        tabGroups: {
          [wtId]: [
            {
              id: groupA,
              worktreeId: wtId,
              activeTabId: null,
              tabOrder: [tab1, tab2],
              recentTabIds: []
            },
            { id: groupB, worktreeId: wtId, activeTabId: null, tabOrder: [tab3], recentTabIds: [] }
          ]
        },
        tabGroupLayouts: {
          [wtId]: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', groupId: groupA },
            second: { type: 'leaf', groupId: groupB }
          }
        },
        activeGroupIdByWorktree: { [wtId]: groupA }
      }

      const sessionListeners = new Set<
        (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
      >()
      const store = {
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
        getAllWorkspaceSessionPartitionIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
        getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
        onStateWritten: () => () => {},
        onWorkspaceSessionWritten: (
          cb: (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
        ) => {
          sessionListeners.add(cb)
          return () => sessionListeners.delete(cb)
        }
      }
      const stream = new WorkspaceLayoutStream({
        store: () => store,
        homeHostId: () => LOCAL_EXECUTION_HOST_ID,
        liveTitle: () => null,
        paneStartFact: () => null
      })
      const heldRows = new MobileSessionSnapshotsByWorktree()
      const viewReports = new WorkspaceViewReports()
      let capturedNext: Parameters<MainSurfacePublisher['withMainOrder']>[0] | null = null
      let capturedProjected: Parameters<MainSurfacePublisher['withMainOrder']>[1] | undefined
      let withMainOrderProjectionCalls = 0
      const lastSessionSpy = vi.spyOn(TerminalSurfaceIndex.prototype, 'lastSessionTabsOf')
      let publisher!: MainSurfacePublisher
      publisher = new MainSurfacePublisher({
        store: () => store,
        reads: () => stream,
        homeHostId: () => LOCAL_EXECUTION_HOST_ID,
        registered: () => null,
        exited: () => false,
        paneStartFact: () => null,
        readyGraphPublisher: () => 1,
        publish: (windowId, graph) => {
          publisher.withMainSurfaces(windowId, graph)
        },
        heldRows: () => heldRows,
        replaceHeldRows: (worktreeId, next, projectedOrder) => {
          capturedNext = next
          capturedProjected = projectedOrder
          const callsBefore = lastSessionSpy.mock.calls.length
          const ordered = publisher.withMainOrder(next, projectedOrder)
          withMainOrderProjectionCalls += lastSessionSpy.mock.calls.length - callsBefore
          heldRows.set(worktreeId, ordered)
          return true
        },
        fenceRows: (snapshot) => snapshot,
        viewOf: () => null,
        publicationEpoch: () => 'gen-1',
        worktreeInstanceId: () => undefined,
        runtimePageIds: () => new Set(),
        livePage: () => ({ certificateFailure: null }),
        keepsRuntimePage: () => false,
        externalRowChanges: createMainRowExternalChangeReader({
          store: () => store,
          viewReports,
          heldRows,
          hasHostWindow: () => true,
          rendererGeneration: () => 'gen-1'
        })
      })

      // Seed unreported workspace so `last.unreported === true` on the next refresh (`shown !== undefined`).
      publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
      expect(publisher.refreshOwnedRows(undefined, false)).toBe(true)

      // Reorder tabs inside groupA so the next refresh passes `shown = previous` to lastSessionTabsOf.
      session = {
        ...session,
        tabGroups: {
          [wtId]: [
            {
              id: groupA,
              worktreeId: wtId,
              activeTabId: null,
              tabOrder: [tab2, tab1],
              recentTabIds: []
            },
            { id: groupB, worktreeId: wtId, activeTabId: null, tabOrder: [tab3], recentTabIds: [] }
          ]
        }
      }
      for (const cb of sessionListeners) {
        cb(LOCAL_EXECUTION_HOST_ID, new Set([wtId]))
      }

      lastSessionSpy.mockClear()
      withMainOrderProjectionCalls = 0
      expect(publisher.refreshOwnedRows([wtId], false)).toBe(true)
      // MainOwnedSessionRows.refresh passes its projection into withMainOrder so withMainOrder never re-projects.
      expect(capturedProjected).toBeDefined()
      expect(withMainOrderProjectionCalls).toBe(0)

      // Full-recompute oracle: shared projectedOrder must match fresh withMainOrder(next, undefined).
      expect(heldRows.get(wtId)).toEqual(publisher.withMainOrder(capturedNext!, undefined))
      await flushMicrotasks()
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'version-only bumps skip contentChanges (preventing row-refresh overflow) while still notifying MainRowStatusMembersCollector and passing its independent full-recompute oracle',
    () => {
      vi.spyOn(layoutCacheOracleGate, 'isMainLayoutCacheOracleEnabled').mockReturnValue(true)
      const wtA = 'repo-1::/tmp/status-members/wt-a'
      const wtB = 'repo-1::/tmp/status-members/wt-b'
      const tabA = makeUuid('80000000', 1)
      const leafA = makeUuid('90000000', 1)
      const tabB = makeUuid('80000000', 2)
      const leafB = makeUuid('90000000', 2)

      const makeTerminalSnapshot = (
        worktree: string,
        tabId: string,
        leafId: string,
        title: string,
        ptyId: string | null,
        snapshotVersion: number
      ): RuntimeMobileSessionTabsSnapshot => ({
        worktree,
        publicationEpoch: 'gen-1',
        snapshotVersion,
        activeGroupId: null,
        activeTabId: `${tabId}:${leafId}`,
        activeTabType: 'terminal',
        tabs: [
          {
            id: `${tabId}:${leafId}`,
            type: 'terminal',
            title,
            parentTabId: tabId,
            leafId,
            ptyId,
            isActive: true,
            parentLayout: {
              root: { type: 'leaf', leafId },
              activeLeafId: leafId,
              expandedLeafId: null
            }
          }
        ]
      })

      const snapshots = new MobileSessionSnapshotsByWorktree()
      const snapA = makeTerminalSnapshot(wtA, tabA, leafA, 'Shell A', 'pty-a1', 1)
      const snapB = makeTerminalSnapshot(wtB, tabB, leafB, 'Shell B', 'pty-b1', 1)
      snapshots.set(wtA, snapA)
      snapshots.set(wtB, snapB)

      const leaves = new Map([
        [
          `${tabA}::${leafA}`,
          {
            tabId: tabA,
            worktreeId: wtA,
            leafId: leafA,
            paneRuntimeId: 10,
            ptyId: 'pty-a1',
            paneTitle: 'Source',
            connected: true,
            writable: true,
            graphSyncedAt: 1
          }
        ]
      ])
      const owned = new Set([wtA, wtB])
      const context = {
        owned,
        snapshots,
        tabs: new Map(),
        leaves,
        getLeafKey: (tabId: string, leafId: string) => `${tabId}::${leafId}`
      }
      const collector = new MainRowStatusMembersCollector()

      // 1. Cold collect seeds both owned workspaces and passes the independent full-recompute oracle.
      const members1 = new Map<string, RendererStatusMember>()
      const reconciled1 = new Set<string>()
      collector.collect(context, members1, reconciled1, new Set(), new Map(), new Set())
      expect(reconciled1).toEqual(new Set([wtA, wtB]))
      expect(members1.get(`${tabA}:${leafA}`)).toMatchObject({
        rendererPtyId: 'pty-a1',
        statusSuppressionTitle: 'Source'
      })

      // 2. Cross-window leaf paneTitle change arrives via a version-only bump (same tabs ref):
      //    contentChanges ignores it (keeping MainOwnedSessionRows incremental), while changes
      //    still notifies MainRowStatusMembersCollector so statusSuppressionTitle stays fresh.
      const contentCursorBefore = snapshots.contentChangeCursor
      leaves.set(`${tabA}::${leafA}`, {
        ...leaves.get(`${tabA}::${leafA}`)!,
        paneTitle: 'Dest Active'
      })
      snapshots.set(wtA, { ...snapA, snapshotVersion: 2 })
      expect(snapshots.changedContentWorktreesSince(contentCursorBefore)).toEqual(new Set())

      const members2 = new Map<string, RendererStatusMember>()
      const reconciled2 = new Set<string>()
      collector.collect(context, members2, reconciled2, new Set(), new Map(), new Set())
      expect(reconciled2).toEqual(new Set([wtA]))
      expect(members2.get(`${tabA}:${leafA}`)).toMatchObject({
        rendererPtyId: 'pty-a1',
        statusSuppressionTitle: 'Dest Active'
      })

      // 3. Independent oracle proof: changing a leaf paneTitle without bumping snapshots or passing
      //    changedMobileWorktrees leaves statusMembersFrom unchanged, and the independent full-recompute
      //    oracle must catch the stale statusSuppressionTitle.
      leaves.set(`${tabA}::${leafA}`, {
        ...leaves.get(`${tabA}::${leafA}`)!,
        paneTitle: 'Unnotified Title'
      })
      expect(() =>
        collector.collect(context, new Map(), new Set(), new Set(), new Map(), new Set())
      ).toThrow(LayoutCacheOracleError)
    }
  )

  it('excludes timeDeltas[0] lead-in from all CPU profile decoders', async () => {
    const { decodeCpuProfile } =
      await import('../../../../../config/scripts/performance/large-profile/decode-cpuprofile.mjs')
    const { summarizeCpuProfile } =
      await import('../../../../../config/scripts/performance/large-profile/cdp-client.mjs')
    const { attributeComponentProfileTimings } =
      await import('../../../../../config/scripts/performance/check-job-log/check-job-log-component-profile.mjs')

    const profile = {
      nodes: [
        {
          id: 1,
          callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 },
          children: [2, 3]
        },
        {
          id: 2,
          callFrame: {
            functionName: 'foreignScan',
            url: 'file:///fake/foreign.js',
            lineNumber: 20,
            columnNumber: 0
          }
        },
        {
          id: 3,
          callFrame: {
            functionName: 'realWork',
            url: 'file:///fake/real.js',
            lineNumber: 10,
            columnNumber: 0
          }
        }
      ],
      startTime: 1_000_000,
      endTime: 1_201_500,
      // 200ms Profiler.start lead-in before samples[0], then three 500us intervals.
      samples: [2, 3, 3, 3],
      timeDeltas: [200_000, 500, 500, 500]
    }

    const decoded = decodeCpuProfile(profile, { topN: 10 })
    const summarized = summarizeCpuProfile(profile, { topN: 10 })
    const component = attributeComponentProfileTimings(profile, ['foreignScan', 'realWork'])

    expect(decoded.activeMs).toBe(2)
    expect(summarized.activeMs).toBe(2)
    expect(decoded.topSelf[0]?.fn).toContain('realWork')
    expect(decoded.topSelf[0]?.ms).toBe(1)
    const foreignDecoded = decoded.topSelf.find((row: { fn: string }) =>
      row.fn.includes('foreignScan')
    )
    expect(foreignDecoded?.ms ?? 0).toBeLessThanOrEqual(0.5)
    const foreignSummarized = summarized.topSelf.find((row: { fn: string }) =>
      row.fn.includes('foreignScan')
    )
    expect(foreignSummarized?.ms ?? 0).toBeLessThanOrEqual(0.5)
    expect(component.foreignScan.selfMs).toBe(0.5)
    expect(component.foreignScan.inclusiveMs).toBe(0.5)
    expect(component.realWork.selfMs).toBe(1)
    expect(component.realWork.inclusiveMs).toBe(1)
  })
})
