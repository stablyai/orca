import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { resolvePublishedPaneAgentIdentity } from '#shared/agent-status/identity/published-pane-agent-identity'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import type { RuntimeTerminalSummary } from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '#shared/workspace-layout/stable-pane-id'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { unmountedSleptLeafHandle } from '../../orchestration/mailbox/routing/unmounted-slept-leaf'
import { selectRuntimeHookAgentRowForPane } from '../../session-lifecycle/projection/runtime-mobile-agent-status-projection'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import {
  getLatestLeafTitle,
  getLatestPtyTitle
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { readTerminalTailPreview } from '../output/tail/terminal-tail-state'
import {
  teammateOfPty,
  type RuntimeLeafRecord,
  type RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { mainPaneVerdict } from '../surface/main-pane-verdict'
import { startedMainTerminalSurfaces } from '../surface/main-terminal-surfaces'
import {
  ptyHoldsRecordedSurface,
  type PtySurfaceTopology
} from '../surface/pty-recorded-surface-topology'
import type { TerminalQueriesDeps } from './terminal-queries-contract'
import { unshownPtyTitle } from './unshown-pty-title'

type SummaryDeps = Pick<TerminalQueriesDeps, 'host' | 'records' | 'ptyHost' | 'sessions' | 'resume'>
type Worktrees = ReadonlyMap<string, ResolvedWorktree>

/** A terminal as lists and `show` describe it, from the pane that shows it or from its process alone. */
export class TerminalSummaries {
  constructor(private readonly deps: SummaryDeps) {}

  ofLeaf(
    leaf: RuntimeLeafRecord,
    worktreesById: Worktrees,
    provenLivePtyIds: ReadonlySet<string> | null = null
  ): RuntimeTerminalSummary {
    const { host, records, ptyHost, resume } = this.deps
    const worktree = worktreesById.get(leaf.worktreeId)
    const tab = records.tabs.get(leaf.tabId) ?? null
    // An unmounted slept agent's pane carries its saved name; minting one would bind a placeholder.
    const handle = unmountedSleptLeafHandle(leaf) ?? records.issueHandle(leaf)
    // Agent Sleep's stopped process stands in for the idle agent it will resume.
    const slept = resume().sleptAgents.find(handle)
    const pty =
      (leaf.ptyId ? records.ptysById.get(leaf.ptyId) : undefined) ?? slept?.pty ?? undefined
    const processTitle = getLatestLeafTitle(
      records.terminalTitles.leafDisplayRecord(leaf),
      tab?.title ?? null
    )
    const paneTitle = this.savedPaneTitle(leaf.worktreeId, leaf.tabId, leaf.leafId)
    const absent = this.isProvenAbsent(leaf.ptyId, provenLivePtyIds)
    const mainPane =
      startedMainTerminalSurfaces(host.service)?.paneOf(leaf.tabId, leaf.leafId) ?? null
    const title =
      mainPane && leaf.parked && pty
        ? unshownPtyTitle(host.service, pty, processTitle, host.store)
        : (mainPane?.manualTitle ?? processTitle)
    // A pane with a status is never connected; its verdict says what the host knows. A slept agent's
    // pane carries a sleeping status yet answers as the idle agent.
    const answers = (asLeaf: boolean): boolean =>
      slept !== null || (!absent && !mainPane?.hasStatus && asLeaf)
    return {
      handle,
      ptyId: leaf.ptyId,
      incarnationId: slept ? null : (pty?.incarnationId ?? null),
      orphaned: false,
      worktreeId: leaf.worktreeId,
      worktreePath: worktree?.path ?? '',
      branch: worktree?.branch ?? '',
      tabId: leaf.tabId,
      leafId: leaf.leafId,
      title,
      ...(paneTitle ? { paneTitle } : {}),
      connected: answers(leaf.connected),
      writable: answers(leaf.writable),
      ...(slept ? sleptOutput(slept.pty) : outputOf(leaf)),
      ...(leaf.lastExitCause ? { exitCause: leaf.lastExitCause } : {}),
      ...this.executionHostField(leaf.ptyId, leaf.worktreeId),
      ...this.agentIdentityField(
        pty,
        processTitle,
        isTerminalLeafId(leaf.leafId) ? makePaneKey(leaf.tabId, leaf.leafId) : null
      ),
      ...(mainPane
        ? {
            verdict: mainPaneVerdict(mainPane, {
              ptysById: records.ptysById,
              livenessOf: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
              inventoryLivePtyIds: provenLivePtyIds,
              controllerHasPty: (ptyId) => ptyHost.ptyController?.hasPty?.(ptyId) === true
            })
          }
        : {})
    }
  }

  ofPty(pty: RuntimePtyWorktreeRecord, worktreesById: Worktrees): RuntimeTerminalSummary {
    const { host, records } = this.deps
    // A teammate's own terminal is named by the Home it runs in, as their devices address it.
    const worktreeId = physicalWorkspaceOf(pty.worktreeId)
    const worktree = worktreesById.get(worktreeId)
    const recorded = records.paneOfPty(pty)
    const pane = parsePaneKey(recorded.paneKey ?? '')
    const orphaned = !ptyHoldsRecordedSurface(pty.ptyId, recorded, this.surfaceTopology())
    const processTitle = getLatestPtyTitle(records.terminalTitles.ptyDisplayRecord(pty))
    const title = orphaned
      ? unshownPtyTitle(host.service, pty, processTitle, host.store)
      : (records.getPtyManualTitle(pty) ?? processTitle)
    const paneTitle =
      orphaned || !recorded.tabId || !pane
        ? null
        : this.savedPaneTitle(pty.worktreeId, recorded.tabId, pane.leafId)
    if (orphaned && this.awaitsPane(pty)) {
      throw new Error('terminal_surface_ownership_unavailable')
    }
    return {
      handle: records.issuePtyHandle(pty),
      ptyId: pty.ptyId,
      incarnationId: pty.incarnationId,
      orphaned,
      ...(orphaned && pane && pane.tabId === recorded.tabId && recorded.paneKey
        ? { recordedPaneKey: recorded.paneKey }
        : {}),
      worktreeId,
      worktreePath: worktree?.path ?? '',
      branch: worktree?.branch ?? '',
      tabId: orphaned ? `pty:${pty.ptyId}` : recorded.tabId!,
      // SAFETY: A later binding read does not prove the cached pane was present.
      leafId: orphaned ? `pty:${pty.ptyId}` : pane!.leafId,
      title,
      ...(paneTitle ? { paneTitle } : {}),
      connected: pty.connected,
      writable: pty.connected,
      ...outputOf(pty),
      ...(pty.lastExitCause ? { exitCause: pty.lastExitCause } : {}),
      ...this.executionHostField(pty.ptyId, worktreeId),
      ...this.agentIdentityField(pty, processTitle, recorded.paneKey)
    }
  }

  /** Only controller-proven local absence counts; remote inventory gaps are unknown, and hasPty rescues spawn/list races. */
  private isProvenAbsent(
    ptyId: string | null,
    provenLivePtyIds: ReadonlySet<string> | null
  ): boolean {
    return (
      provenLivePtyIds !== null &&
      ptyId !== null &&
      !provenLivePtyIds.has(ptyId) &&
      !isRemoteRuntimePtyId(ptyId) &&
      parseAppSshPtyId(ptyId) === null &&
      this.deps.ptyHost.ptyController?.hasPty?.(ptyId) !== true
    )
  }

  /** A live process awaiting its pane binding is not evidence of an orphan. */
  private awaitsPane(pty: RuntimePtyWorktreeRecord): boolean {
    const { ptyRegistrationClaims, terminalLeases } = this.deps.ptyHost
    return (
      !teammateOfPty(pty) &&
      (ptyRegistrationClaims.isPending(pty.ptyId) || terminalLeases.hasActiveSpawns(pty.worktreeId))
    )
  }

  private surfaceTopology(): PtySurfaceTopology {
    const { records } = this.deps
    return {
      graphSequence: records.graphSequence,
      ptyIdHoldingPane: (tabId, leafId) =>
        records.leaves.get(records.getLeafKey(tabId, leafId))?.ptyId
    }
  }

  /** A user's pane name from the saved layout: every client's pane rename lands there. */
  private savedPaneTitle(worktreeId: string, tabId: string, leafId: string): string | null {
    const session = this.deps.sessions.getWorkspaceSessionForWorktree(worktreeId)
    return session?.terminalLayoutsByTabId?.[tabId]?.titlesByLeafId?.[leafId]?.trim() || null
  }

  private executionHostField(
    ptyId: string | null,
    worktreeId: string
  ): { executionHostId?: ExecutionHostId } {
    const fromPtyId = getPtyExecutionHost(ptyId)
    if (fromPtyId === 'foreign') {
      return {}
    }
    const hostId = fromPtyId ?? this.deps.sessions.findExecutionHostId(worktreeId)
    return hostId ? { executionHostId: hostId } : {}
  }

  private agentIdentityField(
    pty: RuntimePtyWorktreeRecord | undefined,
    title: string | null,
    paneKey: string | null
  ): { agentIdentity?: TerminalAgent } {
    const hookRow = paneKey
      ? selectRuntimeHookAgentRowForPane(
          this.deps.host.inputs.getAgentProviderSessionRowsForPane?.(paneKey) ?? []
        )
      : null
    const agentIdentity = resolvePublishedPaneAgentIdentity({
      hookAgent: isTuiAgent(hookRow?.agentType) ? hookRow.agentType : null,
      hookIsLive: hookRow?.agentIsLive,
      launchAgent: pty?.launchAgent ?? pty?.launchCommandAgent,
      foregroundAgent: pty?.foregroundAgent,
      title
    })
    return agentIdentity ? { agentIdentity } : {}
  }
}

type TerminalOutput = Pick<RuntimeTerminalSummary, 'lastOutputAt' | 'preview'>

function outputOf(record: RuntimeLeafRecord | RuntimePtyWorktreeRecord): TerminalOutput {
  return { lastOutputAt: record.lastOutputAt, preview: readTerminalTailPreview(record) }
}

function sleptOutput(stopped: RuntimePtyWorktreeRecord | null): TerminalOutput {
  return stopped ? outputOf(stopped) : { lastOutputAt: null, preview: '' }
}
