import { trackEmptyPaneKeyHook } from './server-transport-rules'
import { MAX_PANE_KEY_LEN } from '../../../shared/agent-hook-listener/listener-limits'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { terminalStatusPayloadMatchesHook } from '../../../shared/agent-status/lifecycle/agent-terminal-status-equivalence'
import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { agentSubagentsEqual } from '../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import { isAgentStatusHeldOpenByChildWork } from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { AgentHookServerIngestLaunch } from './server-ingest-launch'
import {
  antigravityRefusedDoneRetryMs,
  programStatusHookYieldEndsAt,
  programStatusLeaseRenewsHookRow
} from './program-status/hook-precedence'
import { deferProgramStatusRecheck } from './program-status/program-status-recheck'
import type { ProgramStatusFacet } from '../../../shared/program-status/facet'

const PROGRAM_STATUS_FACET_REPUBLISH_MS = 250

export abstract class AgentHookServerIngestTerminal extends AgentHookServerIngestLaunch {
  ingestProgramStatusFacet(event: { paneKey: string; facet: ProgramStatusFacet | null }): void {
    const paneKey = this.paneKeyAliases.resolve(event.paneKey.trim())
    if (
      paneKey.length > MAX_PANE_KEY_LEN ||
      (!parsePaneKey(paneKey) && !parseLegacyNumericPaneKey(paneKey))
    ) {
      return
    }
    const before = this.programStatusFacets.get(paneKey)
    if (!this.programStatusFacets.set(paneKey, event.facet)) {
      return
    }
    if (before !== undefined && event.facet !== null && before.state === event.facet.state) {
      this.programStatusFacetRepublishes.deferUnlessPending(
        paneKey,
        PROGRAM_STATUS_FACET_REPUBLISH_MS,
        (currentPaneKey) => this.republishProgramStatusFacet(currentPaneKey)
      )
      return
    }
    this.programStatusFacetRepublishes.cancel(paneKey)
    this.republishProgramStatusFacet(paneKey)
  }

  ingestTerminalStatus(event: {
    ptyId?: string
    paneKey: string
    tabId?: string
    worktreeId?: string
    connectionId?: string | null
    terminalHandle?: string
    payload: ParsedAgentStatusPayload
    /** `process`: derived from the pane's foreground process rather than parsed from its bytes. */
    origin?: 'process'
    /** Drop this write when a hook has reported the pane since then (the hook owns that command). */
    yieldsToHookSince?: number
    /** Projected from OSC 7501: yields to the pane's hook row (programStatusHookYieldEndsAt). */
    fromProgramStatus?: true
    /** The program left no records: a row only OSC wrote is removed instead. */
    removesProgramStatusRow?: true
    /** Projected at a program end, or written before a finish mark in its chunk: not a running program's report. */
    fromEndedProgram?: true
    /** A repeat that renews a live program row's freshness; the window must see it too. */
    renewsProgramStatusLease?: true
    /** The lease tick settled a child hold no child refreshed; see programStatusHookYieldEndsAt. */
    lapsesProgramStatusChildHold?: true
  }): void {
    const physicalPaneKey = event.paneKey.trim()
    let paneKey = this.paneKeyAliases.resolve(physicalPaneKey)
    const parsedPaneKey = parsePaneKey(paneKey)
    const legacyPaneKey = parseLegacyNumericPaneKey(paneKey)
    if (paneKey.length === 0) {
      trackEmptyPaneKeyHook(event, this.attributionDiagnostics)
      return
    }
    const reportedTabId =
      event.tabId !== undefined && event.tabId.trim().length > 0 ? event.tabId.trim() : undefined
    const runtimeOwnedLegacyPane = Boolean(
      legacyPaneKey &&
      event.ptyId?.trim() &&
      event.terminalHandle?.trim() &&
      reportedTabId === legacyPaneKey.tabId
    )
    // Only PTY ingress can admit legacy keys with runtime identities; HTTP and relay require stable keys or aliases.
    if (paneKey.length > MAX_PANE_KEY_LEN || (!parsedPaneKey && !runtimeOwnedLegacyPane)) {
      return
    }
    const paneTabId = parsedPaneKey?.tabId ?? legacyPaneKey?.tabId
    if (paneKey === physicalPaneKey && reportedTabId !== undefined && reportedTabId !== paneTabId) {
      return
    }
    const tabId = paneKey !== physicalPaneKey ? parsedPaneKey?.tabId : reportedTabId
    const connectionId =
      typeof event.connectionId === 'string' && event.connectionId.trim().length > 0
        ? event.connectionId.trim()
        : null
    const worktreeId = this.rowFiling.workspaceFor(
      paneKey,
      event.worktreeId?.trim() || undefined,
      connectionId
    )
    if (worktreeId === null) {
      return
    }
    const retainedLaunchTokenHash = this.retainedOwnerLaunchTokenHash(paneKey, {
      worktreeId,
      connectionId
    })
    const newRun = event.origin === 'process' && event.payload.state === 'working'
    const allowRetainedOwner = this.paneGate.restartTokens.get(paneKey)?.allowRetainedOwner === true
    // Process-lifetime working proves a new run, like a hook turn boundary.
    const disposition = this.paneGate.decide(
      paneKey,
      newRun
        ? { processNewTurn: true, ...(allowRetainedOwner ? { retainedLaunchTokenHash } : {}) }
        : allowRetainedOwner
          ? { retainedLaunchTokenHash }
          : undefined
    )
    // A running program's own report names its root at work or at rest; a done/error result alone
    // may be the ended program's kept record.
    const programSpeaks =
      event.fromProgramStatus === true &&
      event.removesProgramStatusRow !== true &&
      event.fromEndedProgram !== true &&
      event.renewsProgramStatusLease !== true &&
      event.lapsesProgramStatusChildHold !== true &&
      ((event.payload.mainAgent?.state ?? 'done') !== 'done' ||
        event.payload.sessionBoundary === true)
    const hearsProgram =
      disposition === 'suppress' &&
      event.fromProgramStatus === true &&
      this.admitProgramToRetiredPane(paneKey, programSpeaks)
    if (disposition === 'suppress' && !hearsProgram) {
      return
    }
    if (event.origin === 'process' && event.payload.state === 'working') {
      this.forgetAgentExit(paneKey)
    }
    if (disposition === 'restart') {
      this.observations.rebind(paneKey)
    }
    const terminalHandle =
      typeof event.terminalHandle === 'string' && event.terminalHandle.trim().length > 0
        ? event.terminalHandle.trim()
        : undefined
    let mutationBefore: EnrichedAgentHookEventPayload | undefined
    const indexedPaneKey = terminalHandle
      ? this.getStatusPaneKeyForTerminalHandle(terminalHandle)
      : undefined
    if (indexedPaneKey && indexedPaneKey !== paneKey) {
      const indexedStatus = this.state.lastStatusByPaneKey.get(indexedPaneKey) as
        | EnrichedAgentHookEventPayload
        | undefined
      if (
        indexedStatus &&
        indexedStatus.terminalHandle === terminalHandle &&
        this.sameTerminalOwner(indexedStatus, { connectionId, worktreeId })
      ) {
        mutationBefore = indexedStatus
        this.transferPaneAuthority(indexedPaneKey, paneKey, event.ptyId, Date.now(), {
          authorityVerified: true,
          emitStatusRowMutation: false
        })
        paneKey = this.paneKeyAliases.resolve(paneKey)
      }
    }
    const recorded = this.state.lastStatusByPaneKey.get(paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    const replacesEndedAgent = programSpeaks && this.takesOverEndedAgentRow(paneKey, hearsProgram)
    const previous = replacesEndedAgent ? undefined : recorded
    mutationBefore ??= replacesEndedAgent ? recorded : undefined
    // OSC 7501 names OpenCode 2 `opencode`; the row its hook or launch named keeps the generation.
    const payload: ParsedAgentStatusPayload =
      event.fromProgramStatus === true &&
      event.payload.agentType === 'opencode' &&
      recorded?.payload.agentType === 'opencode2'
        ? { ...event.payload, agentType: 'opencode2' }
        : event.payload
    // OpenCode 1 run loads hooks in-process; a hook during the command owns its status.
    const hookOwnsCommand =
      event.yieldsToHookSince !== undefined &&
      previous?.observation?.origin === 'hook' &&
      previous.receivedAt >= event.yieldsToHookSince
    const now = Date.now()
    // Record ordering before removal, which also marks a program turn boundary.
    const workingSince =
      event.fromProgramStatus === true
        ? this.programStatusFacets.noteState(paneKey, payload, now)
        : undefined
    if (event.removesProgramStatusRow === true) {
      if (this.preservesStoppingAgent(paneKey)) {
        return
      }
      this.hookSilenceRechecks.cancel(paneKey)
      if (previous?.observation?.origin === 'osc') {
        // The program row ended; the pane, aliases and caches remain live.
        if (mutationBefore !== undefined) {
          this.commitStatusRowMutation(mutationBefore, previous)
        }
        this.dropStatusEntry(paneKey)
        this.subscribers.emitPaneCleared({ paneKey, programStatusRemoved: true })
      }
      return
    }
    const helpersIdleAt = this.state.antigravityChildWorkByPaneKey.get(paneKey)?.helpersIdleAt
    const yieldEndsAt =
      event.fromProgramStatus === true
        ? programStatusHookYieldEndsAt(
            previous,
            payload,
            workingSince,
            helpersIdleAt,
            event.lapsesProgramStatusChildHold
          )
        : undefined
    const hookOwnsAgent = yieldEndsAt !== undefined && now < yieldEndsAt
    if (event.fromProgramStatus === true) {
      const delayMs =
        hookOwnsAgent && Number.isFinite(yieldEndsAt)
          ? yieldEndsAt - now
          : antigravityRefusedDoneRetryMs(previous, payload, yieldEndsAt, event)
      deferProgramStatusRecheck({
        rechecks: this.hookSilenceRechecks,
        rows: this.state.lastStatusByPaneKey,
        paneKey,
        yieldedTo: previous?.receivedAt,
        delayMs,
        event,
        reoffer: (retried) => this.ingestTerminalStatus(retried)
      })
    }
    if (hookOwnsAgent && previous && programStatusLeaseRenewsHookRow(previous, event)) {
      this.refreshTerminalStatusEvidence(previous, mutationBefore, { restatesHookRow: true })
      return
    }
    if (
      hookOwnsCommand ||
      hookOwnsAgent ||
      // OSC 7501 uses the hook precedence above; other terminal reports cannot settle child-held work.
      (event.fromProgramStatus !== true &&
        previous?.payload.agentType === 'claude' &&
        payload.agentType === 'claude' &&
        isAgentStatusHeldOpenByChildWork(previous.payload) &&
        previous.payload.subagents?.some((subagent) => subagent.state === 'working') === true)
    ) {
      if (previous && mutationBefore !== undefined) {
        this.commitStatusRowMutation(mutationBefore, previous)
        this.emitEnrichedStatus(previous)
      }
      if (hookOwnsAgent && previous) {
        this.interrupts.settleClaudePromptBlocked(previous)
      }
      return
    }
    const preserveActiveTurnStamp =
      previous?.payload.turnCompletedAt !== undefined &&
      previous.payload.turnCompletedAt === this.rowTiming.turnCompletedAt(paneKey)
    if (
      !previous?.restoredUnconfirmed &&
      previous?.connectionId === connectionId &&
      previous.tabId === tabId &&
      previous.worktreeId === worktreeId &&
      // A terminal handle joins row identity; acquiring or replacing it requires publication.
      previous.terminalHandle === (terminalHandle ?? previous.terminalHandle) &&
      terminalStatusPayloadMatchesHook(previous.payload, payload, preserveActiveTurnStamp) &&
      // OSC 7501 child-only changes still require publication; absent children means none remain.
      (event.fromProgramStatus !== true ||
        agentSubagentsEqual(previous.payload.subagents, payload.subagents))
    ) {
      // An authority transfer must refresh enriched subscribers even for an identical payload.
      this.refreshTerminalStatusEvidence(previous, mutationBefore, {
        emitEnrichedStatus: mutationBefore !== undefined || event.renewsProgramStatusLease === true,
        newRun
      })
      return
    }
    // Terminal status carries no provider session; retain eligible cached identity without treating unknown as a mismatch (#10630).
    const claimedAgentType =
      payload.agentType && payload.agentType !== 'unknown' ? payload.agentType : undefined
    // A live agent's turn after `done` keeps its session (OSC 7501 reports hookless slash commands); a new run or an exited agent's resume-only row does not. Launch seeds are not completed turns.
    const preservedProviderSession =
      previous?.providerSession &&
      (claimedAgentType === undefined || claimedAgentType === previous.payload.agentType) &&
      (previous.payload.state !== 'done' ||
        payload.state === 'done' ||
        previous.observation?.origin === 'launch' ||
        (!newRun && previous.providerSessionOnly !== true))
        ? previous.providerSession
        : undefined
    // Without a new main-agent fact, preserve it only while the row's state and agent still match.
    const preservedMainAgent =
      payload.mainAgent ??
      (previous?.payload.mainAgent &&
      previous.payload.state === payload.state &&
      (claimedAgentType === undefined || claimedAgentType === previous.payload.agentType)
        ? previous.payload.mainAgent
        : undefined)
    // Terminal observations cannot establish prompt-sent telemetry.
    this.applyNormalizedStatus(
      {
        paneKey,
        tabId,
        worktreeId,
        connectionId,
        ...(preservedProviderSession
          ? { providerSession: preservedProviderSession, launchToken: previous?.launchToken }
          : {}),
        ...(terminalHandle ? { terminalHandle } : {}),
        payload: preservedMainAgent ? { ...payload, mainAgent: preservedMainAgent } : payload
      },
      undefined,
      event.origin ?? 'osc',
      undefined,
      mutationBefore,
      newRun || replacesEndedAgent,
      !preservedProviderSession,
      replacesEndedAgent
    )
  }
}
