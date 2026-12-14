import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { OrcaRuntimeWithGetUnpersistedTrackedTitleForPty } from './terminal-title-tracker'
import type { TerminalTitleFactMeta } from '../../../../shared/terminal/output/terminal-output-side-effects'
import { detectAgentStatusFromTitle } from '../../../../shared/agent-status/title/agent-title-status'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { ClaudeTerminalEvidence } from '../../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import { agentStatusTakesTypedInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { hermesNativeTitleStatus } from '../../../../shared/agent-status/title/providers/hermes-terminal-title'
import { jcodePaneTitleStatus } from '../../../../shared/agent-status/title/providers/jcode-terminal-title'

/** Claude fires PermissionRequest just before it reports the block; older wait hooks belong to other prompts. */
const PERMISSION_HOOK_LEAD_MS = 5_000

export abstract class OrcaRuntimeWithApplyTrackedPtyTitle extends OrcaRuntimeWithGetUnpersistedTrackedTitleForPty {
  protected abstract collectPaneKeysForPty(ptyId: string): Set<string>
  protected abstract recordAgentPromptLifecycleState(
    ptyId: string,
    status: AgentStatus | null
  ): void
  protected abstract nextTitleObservationSequence(): number
  protected abstract setPtyManagementTitleFromObservedTitle(
    pty: RuntimePtyWorktreeRecord,
    title: string | null | undefined,
    observedAt: number
  ): void
  protected abstract resolvePtyTuiIdleWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void
  protected abstract shouldDelayPtyBackedMobileSnapshotForForegroundAgent(
    pty: RuntimePtyWorktreeRecord,
    title: string
  ): boolean
  protected abstract getPendingForegroundAgentRefreshForTitle(
    ptyId: string,
    titleObservedAt: number
  ): Promise<boolean> | undefined
  protected abstract delayPtyBackedMobileSnapshotForForegroundAgent(
    ptyId: string,
    titleObservedAt: number,
    foregroundRefresh: Promise<boolean>
  ): void
  protected abstract deliverPendingMessagesForPty(ptyId: string): void
  protected abstract clearAgentPromptCorrelationForPty(ptyId: string): void
  protected abstract collectAgentStatusPaneKeysForPty(ptyId: string): Set<string>
  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void
  /** A title moved a terminal agent to another status; worktree.ps rows show it without a hook row. */
  protected abstract onTitleAgentStatusChanged(): void

  observeClaudeTerminalEvidence(ptyId: string, evidence: ClaudeTerminalEvidence): void {
    if (!this.onClaudeTerminalEvidence || this.ptysById.get(ptyId)?.connectionId) {
      return
    }
    for (const paneKey of this.collectPaneKeysForPty(ptyId)) {
      this.onClaudeTerminalEvidence(paneKey, evidence)
    }
  }

  /** The PTY's agent status under this title: the program's own OSC 7501 activity while it
   *  reports one, else what the title glyph says. */
  protected classifyPtyTitleStatus(ptyId: string, rawTitle: string): AgentStatus | null {
    const agent = this.getPaneTerminalAgent(ptyId)
    return (
      this.ptyTitleTrackersByPtyId.get(ptyId)?.programActivity ??
      hermesNativeTitleStatus(rawTitle, agent) ??
      jcodePaneTitleStatus(rawTitle, agent) ??
      detectAgentStatusFromTitle(rawTitle)
    )
  }

  /** Re-classifies the PTY under new program activity; on null the title's own glyph decides again. */
  protected applyPtyProgramActivity(ptyId: string, activity: AgentStatus | null): void {
    const entry = this.ptyTitleTrackersByPtyId.get(ptyId)
    if (!entry) {
      return
    }
    entry.programActivity = activity
    this.observeClaudeTerminalEvidence(ptyId, { kind: 'activity', status: activity })
    const pty = this.ptysById.get(ptyId)
    if (activity === null && pty?.lastExplicitAgentStatus?.programAtRest) {
      // The at-rest claim was the program's; a later agent in this pane must earn its own.
      const { programAtRest: _ended, ...status } = pty.lastExplicitAgentStatus
      pty.lastExplicitAgentStatus = status
    }
    // A stale-spinner clear stands for the title it replaced, so a dead spinner is not revived.
    // Programs that never set a title still report their status here.
    const title = entry.lastTitle ?? { raw: '', normalized: '' }
    const raw = pty?.titleDisplayClear?.title ?? title.raw
    const changed = this.applyTrackedPtyTitle(ptyId, raw, title.normalized, undefined, {
      statusOnly: true
    })
    // The chunk's session-tab fan-out carries the new status to mobile.
    if (changed && entry.applyingChunk) {
      entry.chunkTouchedSessionTabs = true
    }
  }

  /** Apply one observed OSC title (raw form) to the PTY and leaf records.
   *  Returns true when what the PTY shows changed: its record, or its display-only clear. */
  protected applyTrackedPtyTitle(
    ptyId: string,
    rawTitle: string,
    normalizedTitle: string,
    meta?: TerminalTitleFactMeta,
    /** `statusOnly`: no title was observed, so title evidence, clocks and display stay as they are.
     *  `status`: the agent reported its status some other way, so the title is not classified.
     *  `deliverPendingMail`: false when the caller owns a filtered delivery batch. */
    options: { statusOnly?: boolean; status?: AgentStatus; deliverPendingMail?: boolean } = {}
  ): boolean {
    const { statusOnly = false, status, deliverPendingMail = true } = options
    if (meta?.staleWorkingTitleClear) {
      return this.applyStaleWorkingTitleClear(ptyId, rawTitle, normalizedTitle)
    }
    if (!statusOnly) {
      this.observeClaudeTerminalEvidence(ptyId, { kind: 'title', title: rawTitle })
    }
    // Classify raw titles but store normalized labels to collapse spinner churn (#7880). Identity-only cursor titles affect display without activity evidence (#10258).
    const identityOnlyTitle = this.isLiveCursorNativeTitle(rawTitle, meta)
    const recordedTitle = statusOnly
      ? (this.ptysById.get(ptyId)?.lastOscTitle ?? null)
      : identityOnlyTitle
        ? null
        : normalizedTitle
    const agentStatus =
      status ?? (identityOnlyTitle ? null : this.classifyPtyTitleStatus(ptyId, rawTitle))
    // Why before retiring the clear: the lifecycle counts a turn from the status the clear showed.
    this.recordAgentPromptLifecycleState(ptyId, agentStatus)
    let ptyRecordChanged = false
    let ptyInputEdge = false
    let cameToRest = false
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      const prevStatus = pty.lastAgentStatus
      const prevTitle = pty.lastOscTitle
      // Mail goes to a terminal taking input, at rest or mid-turn, so offer it when the terminal starts
      // taking input (first live status after seed/respawn included); idle titles re-offer upgrades (#12536).
      ptyInputEdge =
        agentStatusTakesTypedInput(agentStatus) &&
        (prevStatus !== agentStatus ||
          !pty.lastAgentStatusObservedLive ||
          (agentStatus === 'idle' && !statusOnly && prevTitle !== recordedTitle))
      cameToRest =
        agentStatus === 'idle' && (prevStatus !== agentStatus || !pty.lastAgentStatusObservedLive)
      const observedAt = this.nextTitleObservationSequence()
      const observedAtEpochMs = identityOnlyTitle ? null : Date.now()
      // A fresh title retires a stale-working display clear, so the row shows the agent again.
      const retiresDisplayClear = !statusOnly && pty.titleDisplayClear != null
      const retiredDisplayTitle = pty.titleDisplayClear?.title
      if (!statusOnly) {
        pty.titleDisplayClear = null
        pty.lastOscTitle = recordedTitle
        pty.lastOscTitleAt = identityOnlyTitle ? null : observedAt
        pty.lastOscTitleEpochMs = observedAtEpochMs
      }
      pty.lastAgentStatus = agentStatus
      pty.lastAgentStatusObservedLive = true
      if (prevStatus === 'working' && agentStatus === null) {
        this.confirmPtyAgentExit(ptyId, true)
      }
      const titleBlocksHooks =
        identityOnlyTitle || terminalTitleBlocksExplicitAgentStatus(recordedTitle)
      if (titleBlocksHooks || prevStatus !== agentStatus) {
        pty.permissionWaitHookedAfterEpochMs =
          !titleBlocksHooks && agentStatus === 'permission' && observedAtEpochMs !== null
            ? Math.max(
                pty.lastAgentStatusRichInvalidatedAtEpochMs ?? 0,
                pty.lastAgentStatusStartedAtEpochMs ?? 0,
                observedAtEpochMs - PERMISSION_HOOK_LEAD_MS
              )
            : undefined
      }
      if (prevStatus !== agentStatus) {
        pty.lastAgentStatusStartedAtEpochMs = observedAtEpochMs
        // Blocked or statusless titles mid-turn keep the turn; only an idle title means at rest.
        if (prevStatus === 'working' || prevStatus === 'idle') {
          pty.lastAgentStatusEndedTurn = prevStatus === 'working'
        }
        if (agentStatus === 'working') {
          pty.lastAgentStatusWorkingStartedAtEpochMs = observedAtEpochMs
        }
      }
      if (prevStatus !== agentStatus || retiresDisplayClear) {
        this.onTitleAgentStatusChanged()
      }
      if (
        titleBlocksHooks ||
        (prevStatus !== null && agentStatus !== null && prevStatus !== agentStatus)
      ) {
        pty.lastAgentStatusRichInvalidatedAtEpochMs = observedAtEpochMs ?? Date.now()
      }
      if (!statusOnly && identityOnlyTitle) {
        pty.managementTitle = null
        pty.managementTitleAt = null
      } else if (!statusOnly) {
        this.setPtyManagementTitleFromObservedTitle(pty, normalizedTitle, observedAt)
      }
      ptyRecordChanged = prevTitle !== recordedTitle || prevStatus !== agentStatus
      // Re-offer idle-to-idle upgrades from name-only to explicit evidence; exclude permission-to-idle and unchanged repaints to avoid tail rescans.
      if (agentStatus === 'idle' && prevStatus !== 'permission' && ptyRecordChanged) {
        this.resolvePtyTuiIdleWaiters(pty, ptyId)
      }
      // Retiring a display clear changes the shown title even when the native title and status repeat.
      ptyRecordChanged ||= retiresDisplayClear && retiredDisplayTitle !== recordedTitle
      const shouldDelayMobileSnapshot =
        ptyRecordChanged &&
        this.shouldDelayPtyBackedMobileSnapshotForForegroundAgent(pty, normalizedTitle)
      let foregroundRefresh: Promise<boolean> | undefined
      // Why: gate on an actual status transition — braille spinner frames
      // mutate the title every tick, so probing per-title-change would stream
      // a foreground query per frame during active work.
      if (prevStatus !== agentStatus) {
        foregroundRefresh = this.ptyForegroundAgent.refresh(ptyId, observedAt)
      } else if (shouldDelayMobileSnapshot) {
        // Why: same-status compatible title changes can arrive before the
        // foreground owner probe settles; publishing them would flicker.
        foregroundRefresh = this.getPendingForegroundAgentRefreshForTitle(ptyId, observedAt)
      }
      if (foregroundRefresh && shouldDelayMobileSnapshot) {
        // Why: report "unchanged" so the per-chunk batch skips the mobile
        // snapshot fan-out; the delayed publish fires when the probe settles.
        ptyRecordChanged = false
        this.delayPtyBackedMobileSnapshotForForegroundAgent(ptyId, observedAt, foregroundRefresh)
      }
    }
    if (agentStatus === 'working' || agentStatus === 'permission') {
      this.orchestrationMailboxPointerDelivery.observeAgentWorking(ptyId)
    } else if (agentStatus === 'idle') {
      this.orchestrationMailboxNotifications.observeAgentIdle(ptyId, cameToRest)
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      // Retain live titles for worktree.ps recomputation, including shell titles that clear stale working state (#1437).
      if (!statusOnly) {
        leaf.lastOscTitle = recordedTitle
        leaf.lastOscTitleAt = identityOnlyTitle ? null : this.nextTitleObservationSequence()
      }
      leaf.lastAgentStatus = agentStatus
      leaf.lastAgentStatusObservedLive = true
    }
    if (ptyInputEdge && deliverPendingMail) {
      this.deliverPendingMessagesForPty(ptyId)
    }
    return ptyRecordChanged
  }

  /** Stale-working clears are display guesses, never readiness/delivery evidence; refresh foreground process and exit/completion evidence without changing title/status records or waiters. */
  private applyStaleWorkingTitleClear(
    ptyId: string,
    rawTitle: string,
    normalizedTitle: string
  ): boolean {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return false
    }
    const nativeStatus = pty.lastAgentStatus
    const clearedStatus = this.classifyPtyTitleStatus(ptyId, rawTitle)
    const observedAt = this.nextTitleObservationSequence()
    const previousTitle = pty.titleDisplayClear?.title ?? pty.lastOscTitle
    pty.titleDisplayClear = { title: normalizedTitle, observedAt, observedAtEpochMs: Date.now() }
    if (nativeStatus === 'working' && clearedStatus === null) {
      this.confirmPtyAgentExit(ptyId, true)
    }
    if (nativeStatus === clearedStatus) {
      return previousTitle !== normalizedTitle
    }
    this.onTitleAgentStatusChanged()
    const foregroundRefresh = this.ptyForegroundAgent.refresh(ptyId, observedAt)
    if (this.shouldDelayPtyBackedMobileSnapshotForForegroundAgent(pty, normalizedTitle)) {
      this.delayPtyBackedMobileSnapshotForForegroundAgent(ptyId, observedAt, foregroundRefresh)
      return false
    }
    return true
  }

  /** Cancel the per-PTY title tracker (stale-title timer included) on PTY
   *  teardown so it cannot fire into pruned records. */
  protected disposePtyTitleTracker(ptyId: string): void {
    this.observeClaudeTerminalEvidence(ptyId, { kind: 'reset' })
    this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.dispose()
    this.ptyTitleTrackersByPtyId.delete(ptyId)
    this.ptyForegroundAgent.forget(ptyId)
    this.openCodeRunLifetime.forgetPty(ptyId)
    this.commandStartedAtByPtyId.delete(ptyId)
    this.mobileSessionTabsAgentStatusHeartbeat.removePty(ptyId)
    this.clientEvents.clearPtyTitleGate(ptyId)
    // Its tracker may have held the pane's only shown title; the flush reads it after teardown.
    this.markPaneLiveTitlesDirty(ptyId)
  }

  protected resetTrackedTerminalStateForProviderGeneration(ptyId: string): void {
    // Reused PTY ids must not inherit predecessor title/parser state.
    this.disposePtyTitleTracker(ptyId)
    this.oscTitleScanTailByPtyId.delete(ptyId)
    this.clearPtyEscapeTail(ptyId)
    this.osc7ScanTailByPtyId.delete(ptyId)
    this.agentStatusOscProcessorsByPtyId.delete(ptyId)
    this.agentPromptLifecycleByPtyId.delete(ptyId)
    this.agentPromptPermissionSequenceByPtyId.delete(ptyId)
    this.clearAgentPromptCorrelationForPty(ptyId)
    this.clearWaitBlockedCheckState(ptyId)
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      pty.lastOscTitle = null
      pty.lastOscTitleAt = null
      pty.lastOscTitleEpochMs = null
      pty.titleDisplayClear = null
      pty.lastAgentStatus = null
      // Why: the prior process's first-party status would otherwise veto idle for its
      // replacement — a stale `working` keeps tui-idle unresolved on the new generation.
      pty.lastExplicitAgentStatus = null
      // Why: the prior process's live frames say nothing about the replacement,
      // so the seed a same-id restore applies must not inherit its authority.
      pty.lastAgentStatusObservedLive = false
      pty.lastAgentStatusStartedAtEpochMs = null
      pty.lastAgentStatusWorkingStartedAtEpochMs = null
      pty.lastAgentStatusEndedTurn = false
      pty.lastAgentStatusRichInvalidatedAtEpochMs = Date.now()
      pty.providerGenerationResetAtEpochMs = pty.lastAgentStatusRichInvalidatedAtEpochMs
      pty.managementTitle = null
      pty.managementTitleAt = null
      pty.waitBlockedAt = null
      pty.tailWaitState = undefined
      pty.commandPaint = undefined
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      leaf.lastOscTitle = null
      leaf.lastOscTitleAt = null
      leaf.lastAgentStatus = null
      leaf.lastAgentStatusObservedLive = false
      leaf.waitBlockedAt = null
      leaf.tailWaitState = undefined
    }
    this.markPaneLiveTitlesDirty(ptyId)
    this.reconcileAgentStatusForEndedProcessFn?.(this.collectAgentStatusPaneKeysForPty(ptyId))
    this.primeWaitBlockedBaselineFromSeededTail(ptyId)
  }

  protected setTerminalSideEffectConsumerAvailable(available: boolean): void {
    this.terminalSideEffectLocalConsumerAvailable = available && this.onTerminalSideEffects !== null
    this.refreshTerminalSideEffectConsumerAvailability()
  }

  protected refreshTerminalSideEffectConsumerAvailability(): void {
    const nextAvailable =
      this.terminalSideEffectLocalConsumerAvailable ||
      this.countTerminalSideEffectConsumingClientEventListeners() > 0
    if (nextAvailable === this.terminalSideEffectConsumerAvailable) {
      return
    }
    this.terminalSideEffectConsumerAvailable = nextAvailable
    for (const entry of this.ptyTitleTrackersByPtyId.values()) {
      entry.tracker.setTransientSideEffectScanningEnabled(nextAvailable)
    }
  }
}
