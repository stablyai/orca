import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { mintAgentStatusFleetEvidence } from '../../../agent-hooks/observations/agent-status-ipc-boundary'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import {
  readAgentOrchestrationProjectionRecords,
  readCapturedOrchestrationFleetAgentStatusSnapshot,
  type TerminalStatusReads
} from '../addressing/orchestration-fleet-agent-status-snapshot'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { RuntimeOrchestrationDeps } from '../runtime-orchestration-contract'
import type { OrchestrationCompatibilityTerminalAuthority } from '../terminal-authority/orchestration-compatibility-authority'
import { captureOrchestrationTerminalCandidates } from './orchestration-terminal-candidates'
import type { RuntimeAgentOrchestrationDependencies } from './runtime-agent-orchestration-projection'

type ReadsDeps = Pick<RuntimeOrchestrationDeps, 'mainSurfaces' | 'host' | 'records' | 'agents'> & {
  openedDb(): OrchestrationDb | null
  dispatchAuthority(
    handle: string,
    context?: TerminalIdentityReadContext
  ): OrchestrationCompatibilityTerminalAuthority | null
}

/** What placing agents on their Dispatches reads of terminals: live, or all from one identity context. */
export class AgentOrchestrationReads {
  constructor(private readonly deps: ReadsDeps) {}

  /** `bound` replaces live reads with the caller's own; without it, a pass may open one context for its reads. */
  dependencies(
    bound?: Partial<RuntimeAgentOrchestrationDependencies>
  ): RuntimeAgentOrchestrationDependencies {
    return {
      ...(bound ? {} : { openReadDependencies: () => this.openInOneContext() }),
      captureTerminalCandidates: () => this.captureTerminalCandidates(),
      getDb: () => this.deps.openedDb(),
      getLeaves: () => this.records.leaves.values(),
      getPtys: () => this.records.ptysById.values(),
      paneOf: (pty) => this.records.paneOfPty(pty),
      capturePaneOf: () => this.records.captureTerminalPaneReader(),
      issueLeafHandle: (leaf) => this.records.issueHandle(leaf),
      issuePtyHandle: (pty) => this.records.issuePtyHandle(pty),
      makePaneKey: (leaf) => this.records.makeRuntimePaneKey(leaf),
      getWorktreeId: (handle) => this.records.getTerminalWorktreeIdForHandle(handle),
      getHandleForPaneKey: (paneKey) => this.records.getTerminalHandleForPaneKey(paneKey),
      getPaneKey: (handle) => this.records.getPaneKeyForTerminalHandle(handle),
      getDispatchAuthority: (handle) => this.deps.dispatchAuthority(handle),
      getAgentStatusSnapshot: () => this.fleetStatus(),
      getAgentStatusForPaneKey: (paneKey, contextForPane) =>
        this.paneStatus(paneKey, contextForPane, {
          getAgentStatusTerminalHandleForPaneKey: (pane) =>
            this.deps.agents().getAgentStatusTerminalHandleForPaneKey(pane),
          getTerminalProcessIncarnation: (handle) =>
            this.records.getTerminalProcessIncarnation(handle)
        }),
      getSessionRecords: () => readAgentOrchestrationProjectionRecords(),
      ...bound
    }
  }

  fleetStatus(
    context?: TerminalIdentityReadContext,
    rows: AgentStatusIpcPayload[] = this.deps.host.inputs.getAgentStatusSnapshot?.() ?? []
  ): readonly FleetAgentStatusEvidence[] {
    // Share one identity read context across all rows so callers without one never fall back to O(rows * ptys) scans.
    const readContext = context ?? this.records.createTerminalIdentityReadContext()
    return readCapturedOrchestrationFleetAgentStatusSnapshot(
      {
        getAgentStatusSnapshotFn: () => rows,
        readObservedAgentStatusPaneIdentityFn: (pane) =>
          this.deps.host.inputs.readObservedAgentStatusPaneIdentity(pane),
        ...this.terminalStatusReadsIn(readContext)
      },
      // One facts view per fleet read; per-pane raw lookups refreshed surfaces/facts on every row.
      this.dependencies(this.identityReadsIn(readContext))
    )
  }

  private get records() {
    return this.deps.records()
  }

  private openInOneContext(): RuntimeAgentOrchestrationDependencies {
    const context = this.records.createTerminalIdentityReadContext()
    return this.dependencies({
      ...this.identityReadsIn(context),
      capturePaneOf: () => context.paneOf,
      getAgentStatusSnapshot: () => this.fleetStatus(context),
      getAgentStatusForPaneKey: (paneKey, contextForPane) =>
        this.paneStatus(paneKey, contextForPane, this.terminalStatusReadsIn(context))
    })
  }

  private identityReadsIn(context: TerminalIdentityReadContext) {
    return {
      paneOf: (pty) => context.paneOf(pty),
      issueLeafHandle: (leaf) => this.records.issueHandle(leaf, context),
      issuePtyHandle: (pty) => this.records.issuePtyHandle(pty, context),
      getWorktreeId: (handle) => this.records.getTerminalWorktreeIdForHandle(handle, context),
      getHandleForPaneKey: (pane) => this.records.getTerminalHandleForPaneKey(pane, context),
      getPaneKey: (handle) => this.records.getPaneKeyForTerminalHandle(handle, context),
      getDispatchAuthority: (handle) => this.deps.dispatchAuthority(handle, context),
      getSessionRecords: () => readAgentOrchestrationProjectionRecords(context)
    } satisfies Partial<RuntimeAgentOrchestrationDependencies>
  }

  private terminalStatusReadsIn(context: TerminalIdentityReadContext): TerminalStatusReads {
    return {
      getAgentStatusTerminalHandleForPaneKey: (pane) =>
        this.records.getTerminalHandleForPaneKey(pane, context) ?? undefined,
      getTerminalProcessIncarnation: (handle) =>
        this.records.getTerminalProcessIncarnation(handle, context)
    }
  }

  private paneStatus(
    paneKey: string,
    contextForPane: ((pane: string) => AgentStatusOrchestrationContext | undefined) | undefined,
    terminalReads: TerminalStatusReads
  ): readonly FleetAgentStatusEvidence[] {
    const { inputs } = this.deps.host
    return (inputs.getPublicAgentStatusSnapshotForPane?.(paneKey) ?? []).map((entry) =>
      mintAgentStatusFleetEvidence(
        entry,
        {
          parts: {
            records: { getTerminalProcessIncarnation: terminalReads.getTerminalProcessIncarnation },
            agents: {
              getAgentStatusTerminalHandleForPaneKey:
                terminalReads.getAgentStatusTerminalHandleForPaneKey,
              getAgentStatusOrchestrationContextForPaneKey:
                contextForPane ??
                ((pane) => this.deps.agents().getAgentStatusOrchestrationContextForPaneKey(pane))
            }
          }
        },
        inputs.readObservedAgentStatusPaneIdentity(paneKey)
      )
    )
  }

  private captureTerminalCandidates() {
    const ptysForPane = this.deps.mainSurfaces.capturePtysForPane()
    return captureOrchestrationTerminalCandidates({
      leaves: this.records.leaves,
      ptys: this.records.ptysById,
      leafKey: (tab, leaf) => this.records.getLeafKey(tab, leaf),
      leavesForId: (id) => this.records.terminalIdentity.paneCandidates.leavesForId(id),
      capturePaneOf: () => this.records.captureTerminalPaneReader(),
      ptysForPane,
      makePaneKey: (leaf) => this.records.makeRuntimePaneKey(leaf),
      issueLeaf: (leaf) => this.records.issueHandle(leaf),
      issuePty: (pty) => this.records.issuePtyHandle(pty)
    })
  }
}
