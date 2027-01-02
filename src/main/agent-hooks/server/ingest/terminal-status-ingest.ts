import { MAX_PANE_KEY_LEN } from '#shared/agent-hook-listener/listener-limits'
import type { AgentHookAttributionDiagnostics } from '#shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import { parseLegacyNumericPaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentExits } from '../exits/agent-exits'
import type { PaneAgents } from '../panes/pane-agents'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneStatusGate } from '../panes/pane-status-gate'
import type { PaneStatusMove } from '../panes/pane-status-move'
import type { RetainedLaunches } from '../panes/retained-launches'
import {
  antigravityRefusedDoneRetryMs,
  isClaudeWaitOverWorkingHook,
  programStatusHookYieldEndsAt,
  programStatusLeaseRenewsHookRow
} from '../program-status/hook-precedence'
import type { PaneProgramStatus } from '../program-status/pane-program-status'
import type { HookRowWorkspaceFiling } from '../rows/hook-row-workspace-filing'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusRowRemoval } from '../rows/status-row-removal'
import type { StatusRowTiming } from '../rows/status-row-timing'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { TerminalEvidenceRefresh } from '../rows/terminal-evidence-refresh'
import type { TerminalHandlePanes } from '../rows/terminal-handle-panes'
import { noteTerminalTurnDuringWait, rowWithEndedWait } from '../turns/ended-passive-wait'
import type { InterruptInference } from '../turns/interrupt-inference'
import type { AgentStatusApplier } from './agent-status-applier'
import { trackEmptyPaneKeyHook } from './empty-pane-key-telemetry'
import type { ProgramPaneClaims } from './program-pane-claims'
import {
  claudeChildWorkHoldsRow,
  hookOwnsCommand,
  payloadForRow,
  preservedRowIdentity,
  repeatedRow,
  speaksForRunningProgram,
  type TerminalReport,
  type TerminalStatusEvent
} from './terminal-status-event'

type Row = EnrichedAgentHookEventPayload

type PaneAddress = Pick<TerminalReport, 'paneKey' | 'tabId' | 'connectionId' | 'worktreeId'>

/** Takes status read off a terminal (its bytes, or its foreground process) into the pane's row,
 *  unless a hook knows better. */
export class TerminalStatusIngest {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: Pick<PaneKeyAliases, 'resolve'>
      rowFiling: Pick<HookRowWorkspaceFiling, 'workspaceFor'>
      paneGate: Pick<PaneStatusGate, 'decide'>
      retainedLaunches: RetainedLaunches
      programClaims: ProgramPaneClaims
      terminalHandles: Pick<TerminalHandlePanes, 'paneKeyOf'>
      paneMove: Pick<PaneStatusMove, 'transfer'>
      agents: Pick<PaneAgents, 'preservesStoppingAgent'>
      exits: Pick<AgentExits, 'forget'>
      observations: Pick<AgentStatusObservationSequencer, 'rebind'>
      rowTiming: Pick<StatusRowTiming, 'turnCompletedAt'>
      programStatus: Pick<PaneProgramStatus, 'facets' | 'deferRecheck' | 'cancelRecheck'>
      interrupts: Pick<InterruptInference, 'settleClaudePromptBlocked'>
      refresh: Pick<TerminalEvidenceRefresh, 'refresh'>
      applier: Pick<AgentStatusApplier, 'apply'>
      removal: Pick<StatusRowRemoval, 'drop'>
      commits: Pick<StatusRowCommits, 'commit'>
      publisher: Pick<StatusPublisher, 'publish'>
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
      attributionDiagnostics: AgentHookAttributionDiagnostics
    }
  ) {}

  readonly ingest = (event: TerminalStatusEvent): void => {
    const address = this.addressOf(event)
    const admission = address && this.admit(address, event)
    if (!address || !admission) {
      return
    }
    const report = this.settleOnRow(address, event, admission.hearsProgram)
    const { paneKey, payload, previous, mutationBefore } = report
    const now = Date.now()
    // Record ordering before removal, which also marks a program turn boundary.
    const workingSince =
      event.fromProgramStatus === true
        ? this.parts.programStatus.facets.noteState(paneKey, payload, now)
        : undefined
    if (event.removesProgramStatusRow === true) {
      this.removeProgramRow(report)
      return
    }
    const hookOwnsAgent =
      event.fromProgramStatus === true && this.yieldsToHook(report, workingSince, now)
    if (hookOwnsAgent && previous && programStatusLeaseRenewsHookRow(previous, event)) {
      this.parts.refresh.refresh(previous, mutationBefore, { restatesHookRow: true })
      return
    }
    if (hookOwnsCommand(report) || hookOwnsAgent || claudeChildWorkHoldsRow(report)) {
      if (previous && mutationBefore !== undefined) {
        this.parts.commits.commit(mutationBefore, previous)
        this.parts.publisher.publish(previous)
      }
      if (hookOwnsAgent && previous) {
        this.parts.interrupts.settleClaudePromptBlocked(previous)
        const ended = rowWithEndedWait(this.parts.rows.state, previous, payload, workingSince)
        if (ended) {
          this.parts.refresh.refresh(ended, previous, { restatesHookRow: true })
        }
      }
      return
    }
    const repeated = repeatedRow(report, this.parts.rowTiming.turnCompletedAt(paneKey))
    if (repeated) {
      // An authority transfer must refresh enriched subscribers even for an identical payload.
      this.parts.refresh.refresh(repeated, mutationBefore, {
        emitEnrichedStatus: mutationBefore !== undefined || event.renewsProgramStatusLease === true,
        newRun: report.newRun
      })
      return
    }
    noteTerminalTurnDuringWait(this.parts.rows.state, previous, payload, workingSince)
    this.apply(report, admission.restarted)
  }

  /** The pane an event speaks for; undefined when it names none this host files rows under. */
  private addressOf(event: TerminalStatusEvent): PaneAddress | undefined {
    const physicalPaneKey = event.paneKey.trim()
    const paneKey = this.parts.aliases.resolve(physicalPaneKey)
    const parsedPaneKey = parsePaneKey(paneKey)
    const legacyPaneKey = parseLegacyNumericPaneKey(paneKey)
    if (paneKey.length === 0) {
      trackEmptyPaneKeyHook(event, this.parts.attributionDiagnostics)
      return undefined
    }
    const reportedTabId = event.tabId?.trim() || undefined
    const runtimeOwnedLegacyPane = Boolean(
      legacyPaneKey &&
      event.ptyId?.trim() &&
      event.terminalHandle?.trim() &&
      reportedTabId === legacyPaneKey.tabId
    )
    // Only PTY ingress can admit legacy keys with runtime identities; HTTP and relay require stable keys or aliases.
    if (paneKey.length > MAX_PANE_KEY_LEN || (!parsedPaneKey && !runtimeOwnedLegacyPane)) {
      return undefined
    }
    const paneTabId = parsedPaneKey?.tabId ?? legacyPaneKey?.tabId
    if (paneKey === physicalPaneKey && reportedTabId !== undefined && reportedTabId !== paneTabId) {
      return undefined
    }
    const connectionId = event.connectionId?.trim() || null
    const worktreeId = this.parts.rowFiling.workspaceFor(
      paneKey,
      event.worktreeId?.trim() || undefined,
      connectionId
    )
    return worktreeId === null
      ? undefined
      : {
          paneKey,
          tabId: paneKey !== physicalPaneKey ? parsedPaneKey?.tabId : reportedTabId,
          connectionId,
          worktreeId
        }
  }

  /** Whether the pane's fences let the event in; undefined refuses it. `hearsProgram`: only because
   *  a running program speaks in a retired pane. */
  private admit(
    { paneKey, connectionId, worktreeId }: PaneAddress,
    event: TerminalStatusEvent
  ): { hearsProgram: boolean; restarted: boolean } | undefined {
    const newRun = startsNewRun(event)
    const retained = this.parts.retainedLaunches.isFenced(paneKey)
      ? {
          retainedLaunchTokenHash: this.parts.retainedLaunches.hashFor(paneKey, {
            worktreeId,
            connectionId
          })
        }
      : undefined
    // Process-lifetime working proves a new run, like a hook turn boundary.
    const disposition = this.parts.paneGate.decide(
      paneKey,
      newRun ? { processNewTurn: true, ...retained } : retained
    )
    const hearsProgram =
      disposition === 'suppress' &&
      event.fromProgramStatus === true &&
      this.parts.programClaims.admitToRetiredPane(paneKey, speaksForRunningProgram(event))
    if (disposition === 'suppress' && !hearsProgram) {
      return undefined
    }
    if (newRun) {
      this.parts.exits.forget(paneKey)
    }
    if (disposition === 'restart') {
      this.parts.observations.rebind(paneKey)
    }
    return { hearsProgram, restarted: disposition === 'restart' }
  }

  /** Follows the terminal's handle to the row it reported under before, then picks the row the
   *  event would change. */
  private settleOnRow(
    address: PaneAddress,
    event: TerminalStatusEvent,
    hearsProgram: boolean
  ): TerminalReport {
    const terminalHandle = event.terminalHandle?.trim() || undefined
    const moved = terminalHandle && this.moveRowOfHandle(terminalHandle, address, event.ptyId)
    const paneKey = moved ? this.parts.aliases.resolve(address.paneKey) : address.paneKey
    const recorded = this.parts.rows.get(paneKey)
    const replacesEndedAgent =
      speaksForRunningProgram(event) &&
      this.parts.programClaims.takesOverEndedRow(paneKey, hearsProgram)
    const previous = replacesEndedAgent ? undefined : recorded
    return {
      ...address,
      event,
      payload: payloadForRow(event, recorded, previous),
      paneKey,
      terminalHandle,
      newRun: startsNewRun(event),
      previous,
      mutationBefore: moved || (replacesEndedAgent ? recorded : undefined),
      replacesEndedAgent
    }
  }

  /** The terminal reported from another pane before: that pane's status comes along. Answers its row. */
  private moveRowOfHandle(
    terminalHandle: string,
    { paneKey, connectionId, worktreeId }: PaneAddress,
    ptyId: string | undefined
  ): Row | undefined {
    const formerPaneKey = this.parts.terminalHandles.paneKeyOf(terminalHandle)
    if (!formerPaneKey || formerPaneKey === paneKey) {
      return undefined
    }
    const row = this.parts.rows.get(formerPaneKey)
    if (
      row?.terminalHandle !== terminalHandle ||
      !sameAgentStatusTerminalOwner(row, { connectionId, worktreeId })
    ) {
      return undefined
    }
    this.parts.paneMove.transfer(formerPaneKey, paneKey, ptyId, Date.now(), {
      authorityVerified: true,
      emitStatusRowMutation: false
    })
    return row
  }

  /** The program row ended; the pane, aliases and caches remain live. */
  private removeProgramRow({ paneKey, previous, mutationBefore }: TerminalReport): void {
    if (this.parts.agents.preservesStoppingAgent(paneKey)) {
      return
    }
    this.parts.programStatus.cancelRecheck(paneKey)
    if (previous?.observation?.origin === 'osc') {
      if (mutationBefore !== undefined) {
        this.parts.commits.commit(mutationBefore, previous)
      }
      this.parts.removal.drop(paneKey)
      this.parts.subscribers.emitPaneCleared({ paneKey, programStatusRemoved: true })
    }
  }

  /** Whether the pane's hook row still outranks this OSC 7501 report, which is then offered again
   *  once that ends. */
  private yieldsToHook(
    { event, paneKey, payload, previous }: TerminalReport,
    workingSince: number | undefined,
    now: number
  ): boolean {
    const { facets } = this.parts.programStatus
    const dialog = facets.openDialog(paneKey)
    const yieldEndsAt = programStatusHookYieldEndsAt(
      previous,
      payload,
      workingSince,
      this.parts.rows.state.antigravityChildWorkByPaneKey.get(paneKey)?.helpersIdleAt,
      event.lapsesProgramStatusChildHold,
      dialog
    )
    const yields = yieldEndsAt !== undefined && now < yieldEndsAt
    this.parts.programStatus.deferRecheck({
      paneKey,
      yieldedTo: previous?.receivedAt,
      delayMs:
        yields && Number.isFinite(yieldEndsAt)
          ? yieldEndsAt - now
          : antigravityRefusedDoneRetryMs(previous, payload, yieldEndsAt, event),
      // A sibling tool's hook moves the row's clock, not Claude's dialog; a later dialog brings its own report.
      ...(isClaudeWaitOverWorkingHook(previous, payload)
        ? { stillStands: (current: string) => facets.openDialog(current) === dialog }
        : {}),
      event,
      reoffer: this.ingest
    })
    return yields
  }

  private apply(report: TerminalReport, restarted: boolean): void {
    const { paneKey, tabId, worktreeId, connectionId, terminalHandle } = report
    const { providerSession, payload } = preservedRowIdentity(report, restarted)
    // Terminal observations cannot establish prompt-sent telemetry.
    this.parts.applier.apply(
      {
        paneKey,
        tabId,
        worktreeId,
        connectionId,
        ...(providerSession ? { providerSession, launchToken: report.previous?.launchToken } : {}),
        ...(terminalHandle ? { terminalHandle } : {}),
        payload
      },
      {
        origin: report.event.origin ?? 'osc',
        mutationBefore: report.mutationBefore,
        newRun: report.newRun || report.replacesEndedAgent,
        retireBinding: !providerSession,
        replacesEndedAgent: report.replacesEndedAgent
      }
    )
  }
}

function startsNewRun(event: TerminalStatusEvent): boolean {
  return event.origin === 'process' && event.payload.state === 'working'
}
