// Perf contract guarding switch-on MainSurfacePublisher 1,846-leaf amplifier:
// 1. ptyRecordForPaneKey uses O(1) leavesForId + mainPtysForPane across 4,811 status rows and matches unindexed full scan.
// 2. settleInstalledWindowGraphLeaves visits only bound leaves via leavesByPtyId, not all persisted leaves.

import { describe, expect, it, vi } from 'vitest'
import { TerminalPaneCandidates } from '../identity/terminal-pane-candidates'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { ptyRecordForPaneKey } from '../query/pty-pane-record'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { settleInstalledWindowGraphLeaves } from '../../session-graph/window-graph-stale-leaves'
import { captureMainTerminalPaneLookup, mainPtysForPane, paneOfPty } from './pty-pane-query'
import type { MainTerminalSurfaces } from './terminal-surface-index'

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
      leaves,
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
})
