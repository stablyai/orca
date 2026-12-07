// Perf contract guarding switch-on MainSurfacePublisher 1,846-leaf amplifier:
// 1. Real MainSurfacePublisher + TerminalSurfaceIndex + TerminalIdentityReadContext keeps 4,811 pane lookups O(1) (<=1 surfaces() & <=1 getRepos()).
// 2. settleInstalledWindowGraphLeaves visits only bound leaves via leavesByPtyId, not all persisted leaves.
// 3. Duplicate-PTY stale leaf binding matches unindexed ptyRecordForPaneKey and does not leak another pane's group in orchestration candidates.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { captureOrchestrationTerminalCandidates } from '../../orchestration/crew/orchestration-terminal-candidates'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { settleInstalledWindowGraphLeaves } from '../../session-graph/window-graph-stale-leaves'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { twinRepoRouteListingToken } from '../../workspaces/session-hosts/twin-repo-session-host'
import { TerminalPaneCandidates } from '../identity/terminal-pane-candidates'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { ptyRecordForPaneKey } from '../query/pty-pane-record'
import { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { createMainRowExternalChangeReader } from './main-owned-session-rows'
import { captureMainSurfacesPtysForPane, mainTerminalSurfaces } from './main-terminal-surfaces'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { captureMainTerminalPaneLookup, mainPtysForPane, paneOfPty } from './pty-pane-query'
import type { MainTerminalSurfaces } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

describe('switch-on main surface persisted-leaf lookup perf contract (1,846 leaves, 4,811 status rows)', () => {
  it('keeps pane lookups O(1), settlement O(bound), and matches full scan', () => {
    const LEAF_COUNT = 1846
    const PTY_COUNT = 80
    const STATUS_ROWS = 4811

    const leaves = new Map<string, RuntimeLeafRecord>()
    const leavesByPtyId = new Map<string, RuntimeLeafRecord[]>()
    const ptys = new Map<string, RuntimePtyWorktreeRecord>()
    const paneCandidates = new TerminalPaneCandidates()
    const surfaceLeaves: MainTerminalSurfaces['leaves'][number][] = []
    const paneFacts = new Map<string, { binding: string; sleeping: boolean }>()
    const worktreeIds = new Set<string>()

    for (let i = 0; i < LEAF_COUNT; i += 1) {
      const ws = `repo-local-${i % 250}::/local/repo-local-${i % 250}/wt-${Math.floor(i / 250)}`
      const tabId = `tab-${i}`
      const leafId = `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`
      const key = `${tabId}::${leafId}`
      const ptyId = i < PTY_COUNT ? `pty-${i}` : null
      worktreeIds.add(ws)
      const leaf: RuntimeLeafRecord = {
        tabId,
        worktreeId: ws,
        leafId,
        paneRuntimeId: i < 20 ? i + 1 : -1,
        paneTitle: null,
        title: `Terminal ${i}`,
        ptyId,
        ptyGeneration: 1,
        connected: ptyId !== null,
        writable: ptyId !== null,
        parked: i >= 20,
        lastOutputAt: null,
        lastExitCode: null,
        lastExitCause: null,
        tailBuffer: EMPTY_TAIL_LINE_RING,
        tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
        tailTranscriptChars: 0,
        tailPartialLine: '',
        tailPendingAnsi: '',
        tailRedrawCursor: null,
        tailTruncated: false,
        tailLinesTotal: 0,
        tailPreview: '',
        waitBlockedAt: null,
        lastAgentStatus: null,
        lastAgentStatusObservedLive: false,
        lastOscTitle: null,
        lastOscTitleAt: null,
        paneTitleUpdatedAt: 1
      }
      leaves.set(key, leaf)
      paneCandidates.leaves.set(key, [leafId])
      if (ptyId) {
        leavesByPtyId.set(ptyId, [leaf])
      }
      surfaceLeaves.push({
        tabId,
        worktreeId: ws,
        leafId,
        paneRuntimeId: -1,
        paneTitle: null,
        title: `Terminal ${i}`,
        ptyId
      })
      paneFacts.set(key, { binding: `${ptyId ?? ''}#`, sleeping: false })
      if (ptyId) {
        const pty: RuntimePtyWorktreeRecord = {
          ptyId,
          worktreeId: ws,
          connectionId: null,
          runtimeSessionOwned: false,
          isWsl: null,
          wslDistro: null,
          connected: true,
          disconnectedAt: null,
          incarnationId: `inc-${i}`,
          launchConfig: null,
          launchToken: null,
          launchIncarnationId: null,
          launchAgent: null,
          launchCommandAgent: null,
          agentSessionOwners: [],
          foregroundAgent: null,
          lastOutputAt: null,
          lastExitCode: null,
          lastExitCause: null,
          tailBuffer: EMPTY_TAIL_LINE_RING,
          tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
          tailTranscriptChars: 0,
          tailPartialLine: '',
          tailPendingAnsi: '',
          tailRedrawCursor: null,
          tailTruncated: false,
          tailLinesTotal: 0,
          tailPreview: '',
          tabId,
          paneKey: `${tabId}:${leafId}`,
          surfaceRecordedAtGraphSequence: 1,
          waitBlockedAt: null,
          lastAgentStatus: null,
          lastAgentStatusObservedLive: false,
          lastAgentStatusStartedAtEpochMs: null,
          lastAgentStatusRichInvalidatedAtEpochMs: null,
          lastOscTitle: null,
          lastOscTitleAt: null,
          lastOscTitleEpochMs: null,
          managementTitle: null,
          managementTitleAt: null,
          controllerTitle: null,
          title: null,
          titleUpdatedAt: null
        }
        ptys.set(ptyId, pty)
        paneCandidates.setPty(pty)
      }
    }

    const surfaces: MainTerminalSurfaces = {
      tabs: [],
      leaves: surfaceLeaves,
      worktreeIds,
      paneFacts
    }
    const registered = (ptyId: string) => {
      const p = ptys.get(ptyId)
      return p ? { worktreeId: p.worktreeId, incarnationId: p.incarnationId ?? null } : null
    }
    let capturePaneOfCalls = 0
    const capturePaneOf = () => {
      capturePaneOfCalls += 1
      const lookup = captureMainTerminalPaneLookup(surfaces, registered)
      return (pty: Parameters<typeof paneOfPty>[0]) => paneOfPty(pty, lookup)
    }

    const statusPanes: string[] = []
    for (let i = 0; i < STATUS_ROWS; i += 1) {
      if (i < LEAF_COUNT) {
        const leaf = surfaceLeaves[i]!
        statusPanes.push(`${leaf.tabId}:${leaf.leafId}`)
      } else {
        statusPanes.push(
          `old-tab-${i}:${String(i + 10000).padStart(8, '0')}-0000-4000-8000-000000000000`
        )
      }
    }

    let matchedIndexed = 0
    for (const paneKey of statusPanes) {
      const rec = ptyRecordForPaneKey(paneKey, {
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        capturePaneOf,
        leavesForId: (id) => paneCandidates.leavesForId(id),
        ptysForPane: (pane) => mainPtysForPane(surfaces, pane)
      })
      if (rec) {
        matchedIndexed += 1
      }
    }
    expect(matchedIndexed).toBe(PTY_COUNT)
    expect(capturePaneOfCalls).toBe(0)

    // Parity oracle against unindexed full scan on live, parked, moved-tab, and unmatched panes
    const samplePanes = [
      statusPanes[0]!,
      statusPanes[PTY_COUNT - 1]!,
      statusPanes[PTY_COUNT]!,
      statusPanes[LEAF_COUNT - 1]!,
      statusPanes[STATUS_ROWS - 1]!,
      `moved-tab:${surfaceLeaves[5]!.leafId}`
    ]
    for (const paneKey of samplePanes) {
      const indexed = ptyRecordForPaneKey(paneKey, {
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        capturePaneOf,
        leavesForId: (id) => paneCandidates.leavesForId(id),
        ptysForPane: (pane) => mainPtysForPane(surfaces, pane)
      })
      const unindexed = ptyRecordForPaneKey(paneKey, {
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        capturePaneOf
      })
      expect(indexed?.ptyId ?? null).toBe(unindexed?.ptyId ?? null)
    }

    // settleInstalledWindowGraphLeaves with leavesByPtyId visits only the 80 bound leaves
    let adoptCalls = 0
    let issueCalls = 0
    settleInstalledWindowGraphLeaves({
      leavesByPtyId,
      getLeafKey: (t, l) => `${t}::${l}`,
      previousLeaves: leaves,
      graphWasReady: true,
      hasOrchestrationDb: true,
      hasDispatchContexts: true,
      adoptPreAllocatedHandle: () => {
        adoptCalls += 1
      },
      issueHandle: () => {
        issueCalls += 1
      },
      deliverPendingMessagesForPty: () => {}
    })
    expect(adoptCalls).toBe(PTY_COUNT)
    expect(issueCalls).toBe(PTY_COUNT)
  })

  it('captures surfaces once per read through real MainSurfacePublisher + TerminalSurfaceIndex + twin token cache', () => {
    const LEAF_COUNT = 1846
    const PTY_COUNT = 80
    const STATUS_ROWS = 4811
    const REPO_COUNT = 366

    const repos: Repo[] = []
    for (let r = 0; r < REPO_COUNT; r += 1) {
      const repoId = `repo-local-${r}`
      repos.push({
        id: repoId,
        path: `/local/${repoId}`,
        displayName: repoId,
        badgeColor: '#3b82f6',
        addedAt: 1
      })
    }

    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      unifiedTabs: {},
      tabGroups: {},
      tabGroupLayouts: {},
      activeTabIdByWorktree: {},
      activeGroupIdByWorktree: {},
      activeTabTypeByWorktree: {},
      lastVisitedAtByWorktreeId: {},
      defaultTerminalTabsAppliedByWorktreeId: {}
    }
    const leaves = new Map<string, RuntimeLeafRecord>()
    const ptys = new Map<string, RuntimePtyWorktreeRecord>()
    const paneCandidates = new TerminalPaneCandidates()
    const statusPanes: string[] = []
    const cachedWorktrees: { id: string; hostId: ExecutionHostId }[] = []

    for (let i = 0; i < LEAF_COUNT; i += 1) {
      const repoId = `repo-local-${i % REPO_COUNT}`
      const ws = `${repoId}::/local/${repoId}/wt-${Math.floor(i / REPO_COUNT)}`
      const tabId = `tab-${i}`
      const groupId = `grp-${i}`
      const leafId = `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`
      const ptyId = i < PTY_COUNT ? `pty-${i}` : null
      cachedWorktrees.push({ id: ws, hostId: LOCAL_EXECUTION_HOST_ID })
      session.tabsByWorktree[ws] = [
        {
          id: tabId,
          ptyId,
          worktreeId: ws,
          title: `Terminal ${i}`,
          defaultTitle: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1_700_000_000_000 + i
        }
      ]
      session.terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: ptyId ? { [leafId]: ptyId } : {}
      }
      session.unifiedTabs![ws] = [
        {
          id: tabId,
          entityId: tabId,
          contentType: 'terminal',
          label: `Terminal ${i}`,
          groupId,
          worktreeId: ws,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          sortOrder: 0,
          createdAt: 1_700_000_000_000 + i,
          customLabel: null,
          color: null
        }
      ]
      session.tabGroups![ws] = [
        { id: groupId, worktreeId: ws, activeTabId: tabId, tabOrder: [tabId] }
      ]
      session.tabGroupLayouts![ws] = { type: 'leaf', groupId }
      session.activeTabIdByWorktree![ws] = tabId
      session.activeGroupIdByWorktree![ws] = groupId
      session.activeTabTypeByWorktree![ws] = 'terminal'
      session.lastVisitedAtByWorktreeId![ws] = 1_700_000_000_000 + i
      session.defaultTerminalTabsAppliedByWorktreeId![ws] = true

      const key = `${tabId}::${leafId}`
      const leaf: RuntimeLeafRecord = {
        tabId,
        worktreeId: ws,
        leafId,
        paneRuntimeId: -1,
        paneTitle: null,
        title: `Terminal ${i}`,
        ptyId,
        ptyGeneration: 1,
        connected: ptyId !== null,
        writable: ptyId !== null,
        parked: true,
        lastOutputAt: null,
        lastExitCode: null,
        lastExitCause: null,
        tailBuffer: EMPTY_TAIL_LINE_RING,
        tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
        tailTranscriptChars: 0,
        tailPartialLine: '',
        tailPendingAnsi: '',
        tailRedrawCursor: null,
        tailTruncated: false,
        tailLinesTotal: 0,
        tailPreview: '',
        waitBlockedAt: null,
        lastAgentStatus: null,
        lastAgentStatusObservedLive: false,
        lastOscTitle: null,
        lastOscTitleAt: null,
        paneTitleUpdatedAt: 1
      }
      leaves.set(key, leaf)
      paneCandidates.leaves.set(key, [leafId])
      statusPanes.push(`${tabId}:${leafId}`)
      if (ptyId) {
        const pty: RuntimePtyWorktreeRecord = {
          ptyId,
          worktreeId: ws,
          connectionId: null,
          runtimeSessionOwned: false,
          isWsl: null,
          wslDistro: null,
          connected: true,
          disconnectedAt: null,
          incarnationId: null,
          launchConfig: null,
          launchToken: null,
          launchIncarnationId: null,
          launchAgent: null,
          launchCommandAgent: null,
          agentSessionOwners: [],
          foregroundAgent: null,
          lastOutputAt: null,
          lastExitCode: null,
          lastExitCause: null,
          tailBuffer: EMPTY_TAIL_LINE_RING,
          tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
          tailTranscriptChars: 0,
          tailPartialLine: '',
          tailPendingAnsi: '',
          tailRedrawCursor: null,
          tailTruncated: false,
          tailLinesTotal: 0,
          tailPreview: '',
          tabId: null,
          paneKey: null,
          surfaceRecordedAtGraphSequence: 0,
          waitBlockedAt: null,
          lastAgentStatus: null,
          lastAgentStatusObservedLive: false,
          lastAgentStatusStartedAtEpochMs: null,
          lastAgentStatusRichInvalidatedAtEpochMs: null,
          lastOscTitle: null,
          lastOscTitleAt: null,
          lastOscTitleEpochMs: null,
          managementTitle: null,
          managementTitleAt: null,
          controllerTitle: null,
          title: null,
          titleUpdatedAt: null
        }
        ptys.set(ptyId, pty)
      }
    }
    for (let i = LEAF_COUNT; i < STATUS_ROWS; i += 1) {
      statusPanes.push(
        `old-tab-${i}:${String(i + 10000).padStart(8, '0')}-0000-4000-8000-000000000000`
      )
    }

    const stateListeners = new Set<(domains?: readonly string[]) => void>()
    const emptyGenerations = new Map<string, number>()
    const settings = getDefaultSettings('/tmp')
    let getReposCalls = 0
    let hostIdsCalls = 0
    const store = {
      getRepos: () => {
        getReposCalls += 1
        return repos
      },
      getSettings: () => settings,
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => {
        hostIdsCalls += 1
        return [LOCAL_EXECUTION_HOST_ID] as ExecutionHostId[]
      },
      getAllWorkspaceSessionPartitionIds: () => {
        hostIdsCalls += 1
        return [LOCAL_EXECUTION_HOST_ID] as ExecutionHostId[]
      },
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerations: () => emptyGenerations,
      getPtyBindingGenerationVersion: () => 1,
      getHeldLayouts: () => undefined,
      onWorkspaceSessionWritten: () => () => {},
      onWorkspaceSessionOperationEnded: () => () => {},
      onStateWritten: (fn: (domains?: readonly string[]) => void) => {
        stateListeners.add(fn)
        return () => {
          stateListeners.delete(fn)
        }
      }
    }

    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      routeListingToken: () => twinRepoRouteListingToken(store, cachedWorktrees),
      paneStartFact: () => null
    })
    stream.subscribe(() => {})

    const heldRows = new MobileSessionSnapshotsByWorktree()
    const viewReports = new WorkspaceViewReports()
    const readExternal = createMainRowExternalChangeReader({
      store: () => store,
      viewReports,
      heldRows,
      hasHostWindow: () => true,
      rendererGeneration: () => 'gen-1'
    })
    const host: MainTerminalSurfacesHost = {
      store: () => store,
      reads: () => stream,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      registered: (ptyId) => {
        const p = ptys.get(ptyId)
        return p ? { worktreeId: p.worktreeId, incarnationId: p.incarnationId ?? null } : null
      },
      exited: () => false,
      paneStartFact: () => null,
      readyGraphPublisher: () => 1,
      publish: () => {},
      heldRows: () => heldRows,
      replaceHeldRows: (worktreeId, next) => {
        heldRows.set(worktreeId, next)
        return true
      },
      fenceRows: (rows) => rows,
      viewOf: (worktreeId) => viewReports.viewOf(worktreeId, true),
      publicationEpoch: (prev) => prev ?? 'gen-1',
      worktreeInstanceId: () => undefined,
      keepsRuntimePage: () => false,
      runtimePageIds: () => new Set(),
      livePage: () => ({ certificateFailure: null }),
      externalRowChanges: (since) => readExternal(since),
      routeListingToken: () => twinRepoRouteListingToken(store, cachedWorktrees)
    }

    const runtimeToken = {}
    const publisher = mainTerminalSurfaces(runtimeToken, () => host)
    publisher.surfaces()

    // Steady-state batch read of 4,811 rows via TerminalIdentityReadContext + captureMainSurfacesPtysForPane
    hostIdsCalls = 0
    const reposBeforeBatch = getReposCalls
    const readContext = new TerminalIdentityReadContext({
      handles: new Map(),
      reverse: new Map(),
      leaves,
      ptys,
      sshTerminals: new Map(),
      capturePaneOf: () => {
        const lookup = publisher.capturePaneLookup()
        return (pty) => paneOfPty(pty, lookup)
      },
      leavesForId: (id) => paneCandidates.leavesForId(id),
      capturePtysForPane: () => captureMainSurfacesPtysForPane(runtimeToken)
    })

    let matched = 0
    for (const paneKey of statusPanes) {
      const rec = ptyRecordForPaneKey(
        paneKey,
        {
          leaves,
          ptys,
          leafKey: (t, l) => `${t}::${l}`,
          capturePaneOf: () => readContext.paneOf
        },
        readContext
      )
      if (rec) {
        matched += 1
      }
    }
    expect(matched).toBe(PTY_COUNT)
    // Batch captured surfaces once (not 4,811 times) and never recopied getRepos() in steady state.
    expect(hostIdsCalls).toBeLessThanOrEqual(2)
    if (process.env.ORCA_LAYOUT_CACHE_ORACLE !== '1') {
      expect(getReposCalls).toBe(reposBeforeBatch)
    }
  })

  it('matches unindexed full scan and keeps stale duplicate-PTY bindings from pulling another pane into orchestration candidates', () => {
    const staleLeafId = '11111111-0000-4000-8000-000000000000'
    const ownerLeafId = '22222222-0000-4000-8000-000000000000'
    const stalePane = `tab-stale:${staleLeafId}`
    const ownerPane = `tab-owner:${ownerLeafId}`
    const ws = 'repo-local-0::/local/repo-local-0/wt-0'
    const ptyId = 'pty-dup'

    const pty: RuntimePtyWorktreeRecord = {
      ptyId,
      worktreeId: ws,
      connectionId: null,
      runtimeSessionOwned: false,
      isWsl: null,
      wslDistro: null,
      connected: true,
      disconnectedAt: null,
      incarnationId: 'live-inc',
      launchConfig: null,
      launchToken: null,
      launchIncarnationId: null,
      launchAgent: null,
      launchCommandAgent: null,
      agentSessionOwners: [],
      foregroundAgent: null,
      lastOutputAt: null,
      lastExitCode: null,
      lastExitCause: null,
      tailBuffer: EMPTY_TAIL_LINE_RING,
      tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
      tailTranscriptChars: 0,
      tailPartialLine: '',
      tailPendingAnsi: '',
      tailRedrawCursor: null,
      tailTruncated: false,
      tailLinesTotal: 0,
      tailPreview: '',
      tabId: null,
      paneKey: null,
      surfaceRecordedAtGraphSequence: 0,
      waitBlockedAt: null,
      lastAgentStatus: null,
      lastAgentStatusObservedLive: false,
      lastAgentStatusStartedAtEpochMs: null,
      lastAgentStatusRichInvalidatedAtEpochMs: null,
      lastOscTitle: null,
      lastOscTitleAt: null,
      lastOscTitleEpochMs: null,
      managementTitle: null,
      managementTitleAt: null,
      controllerTitle: null,
      title: null,
      titleUpdatedAt: null
    }
    const ptys = new Map<string, RuntimePtyWorktreeRecord>([[ptyId, pty]])
    const leaves = new Map<string, RuntimeLeafRecord>()
    const surfaces: MainTerminalSurfaces = {
      tabs: [],
      leaves: [
        {
          tabId: 'tab-stale',
          worktreeId: ws,
          leafId: staleLeafId,
          paneRuntimeId: -1,
          paneTitle: null,
          title: 'Stale',
          ptyId
        },
        {
          tabId: 'tab-owner',
          worktreeId: ws,
          leafId: ownerLeafId,
          paneRuntimeId: -1,
          paneTitle: null,
          title: 'Owner',
          ptyId
        }
      ],
      worktreeIds: new Set([ws]),
      paneFacts: new Map([
        [
          `tab-stale::${staleLeafId}`,
          { binding: `${ptyId}#`, sleeping: false, incarnationId: 'old-inc' }
        ],
        [
          `tab-owner::${ownerLeafId}`,
          { binding: `${ptyId}#`, sleeping: false, incarnationId: 'live-inc' }
        ]
      ])
    }
    const capturePaneOf = () => {
      const lookup = captureMainTerminalPaneLookup(surfaces, (id) =>
        id === ptyId ? { worktreeId: ws, incarnationId: 'live-inc' } : null
      )
      return (record: Parameters<typeof paneOfPty>[0]) => paneOfPty(record, lookup)
    }

    // S3-B: ptyRecordForPaneKey with ptysForPane matches unindexed capturePaneOf scan when two leaves bind the same PTY.
    for (const paneKey of [stalePane, ownerPane]) {
      const indexed = ptyRecordForPaneKey(paneKey, {
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        capturePaneOf,
        leavesForId: () => [],
        ptysForPane: (pane) => mainPtysForPane(surfaces, pane)
      })
      const unindexed = ptyRecordForPaneKey(paneKey, {
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        capturePaneOf
      })
      expect(indexed?.ptyId ?? null).toBe(unindexed?.ptyId ?? null)
    }
    expect(
      ptyRecordForPaneKey(stalePane, {
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        capturePaneOf,
        leavesForId: () => [],
        ptysForPane: (pane) => mainPtysForPane(surfaces, pane)
      })
    ).toBeNull()

    // S2: orchestration candidates for stale leaf L must NOT pull in owning pane M's group.
    const makeCandidates = (withIndex: boolean) =>
      captureOrchestrationTerminalCandidates({
        leaves,
        ptys,
        leafKey: (t, l) => `${t}::${l}`,
        leavesForId: () => [],
        ...(withIndex ? { ptysForPane: (pane) => mainPtysForPane(surfaces, pane) } : {}),
        capturePaneOf,
        makePaneKey: (leaf) => `${leaf.tabId}:${leaf.leafId}`,
        issueLeaf: (leaf) => `leaf:${leaf.leafId}`,
        issuePty: (record) => `pty:${record.ptyId}`
      })

    const indexedCandidates = makeCandidates(true)
    const unindexedCandidates = makeCandidates(false)
    expect(indexedCandidates(stalePane).map((g) => g.paneKey)).toEqual([])
    expect(indexedCandidates(stalePane).map((g) => g.paneKey)).toEqual(
      unindexedCandidates(stalePane).map((g) => g.paneKey)
    )
    expect(indexedCandidates(ownerPane).map((g) => g.paneKey)).toEqual([ownerPane])
    expect(indexedCandidates(ownerPane).map((g) => g.paneKey)).toEqual(
      unindexedCandidates(ownerPane).map((g) => g.paneKey)
    )
  })
})
