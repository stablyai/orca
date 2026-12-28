import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { mobileTerminalTabPaneKey } from '../../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import { buildRuntimeMobileAgentStatus } from '../../session-lifecycle/projection/runtime-mobile-agent-status-builder'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import {
  selectFreshAgentRowForMobileTab,
  type RuntimeAgentRowSnapshot
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'

/** What a phone shows of the agent in a terminal tab. */
export class MobileTabAgentStatus {
  constructor(
    private readonly records: TerminalRecords,
    private readonly agents: Pick<PaneAgents, 'restoredAgentDialogs'>
  ) {}

  /** The newest hook row still fresh for the tab's pane, or for a handle its terminal goes by. */
  freshRow(
    paneKey: string,
    pty: RuntimePtyWorktreeRecord | null,
    getRows: (paneKey: string, terminalHandle: string | null) => AgentStatusIpcPayload[]
  ): RuntimeAgentRowSnapshot | null {
    const paneMatch = selectFreshAgentRowForMobileTab({
      paneKey,
      terminalHandle: null,
      hookRows: getRows(paneKey, null)
    })
    if (paneMatch || !pty) {
      return paneMatch
    }
    // OSC may name a leaf or incarnation handle; reuse worktree.ps's non-minting inventory to rejoin central status after tab remints.
    for (const terminalHandle of this.records.getExistingTerminalHandlesForPtyId(pty.ptyId)) {
      const handleMatch = selectFreshAgentRowForMobileTab({
        paneKey,
        terminalHandle,
        hookRows: getRows(paneKey, terminalHandle)
      })
      if (handleMatch) {
        return handleMatch
      }
    }
    return null
  }

  build(
    ...[pty, tab, terminalHandle, retained, getRows]: Parameters<
      RuntimeMobileSessionProjectionHost['buildPtyStatus']
    >
  ): ReturnType<RuntimeMobileSessionProjectionHost['buildPtyStatus']> {
    const { terminalTitles, terminalRunFacts, ptysById } = this.records
    // Phone status uses display records to include stale-working title clears.
    const displayPty = pty ? terminalTitles.ptyDisplayRecord(pty) : null
    return buildRuntimeMobileAgentStatus(displayPty, tab, terminalHandle, retained, getRows, {
      getPaneKey: mobileTerminalTabPaneKey,
      getLeaf: (candidate) => this.displayLeafOf(candidate),
      getTrackedTitle: (ptyId) => terminalTitles.unpersisted(ptyId),
      getPtyTitleObservedAtEpochMs: (ptyId) =>
        ptyId ? (ptysById.get(ptyId)?.lastOscTitleEpochMs ?? null) : null,
      getPtyProcessStartedAtEpochMs: (ptyId) => terminalRunFacts.readProcessStartedAt(ptyId),
      restoredShellsMayHold: (ptyId) =>
        this.agents.restoredAgentDialogs.mayHoldBackgroundShells(ptyId)
    })
  }

  private displayLeafOf({ parentTabId, leafId }: RuntimeMobileSessionTerminalTab) {
    const leaf = this.records.leaves.get(this.records.getLeafKey(parentTabId, leafId))
    return leaf ? this.records.terminalTitles.leafDisplayRecord(leaf) : null
  }
}
