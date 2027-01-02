import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { isNewTurnEvent } from '#shared/agent-hook-listener/provider-event-routing'
import {
  CLAUDE_LATE_PERSON_PROMPT_EVENT,
  CLAUDE_LATE_PROMPT_SUBMIT_EVENT,
  CLAUDE_TYPED_PROMPT_EVENT
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-prompt-turn-order'
import { retainHookRootContext } from '#shared/agent-hook-listener/pane-provider-session'
import {
  needsHookRootEvidence,
  readHookProcessVerdict
} from '#shared/agent-hook-listener/presence/agent-hook-owner-presence'
import { previewHookPresence } from '#shared/agent-hook-listener/presence/agent-hook-presence-transition'
import {
  reportsOnlyClaudeModel,
  withReportedClaudeModel
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-model-switch'
import { reconcileCodexStatusEvent } from '#shared/agent-hook-listener/providers/codex/codex-session-start'
import { reportsOnlyComposerDraft } from '#shared/agent-hook-listener/providers/pi-family/reported-composer-draft'
import { resolveCancelVerdictLatch } from '#shared/agent-hook-listener/state/agent-hook-cancel-verdict-latch'
import {
  resolveAgentStatusIdentity,
  shouldSuppressInheritedTerminalStatus
} from '#shared/agent-status/identity/agent-status-identity'
import type { AgentStatusObservationOrigin } from '#shared/agent-status/contracts/agent-status-observation'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import {
  type AgentProcessIdentity,
  isSameAgentProcess
} from '#shared/agent-status/process/agent-process-presence'
import {
  attachClaudePermissionToolUseId,
  shouldKeepClaudePermissionVisible,
  withPairedClaudeWork,
  withPermissionSettlement
} from '../claude/claude-permission-rows'
import type { AgentEndings } from '../exits/agent-endings'
import { claimsPaneAfterExit } from '../exits/agent-exit-evidence'
import type { AgentExits } from '../exits/agent-exits'
import type { EndedAgentReconciliation } from '../exits/ended-agent-reconciliation'
import { resolvedHookAgentType, resumedAcceptedTurn } from '../panes/pane-agent-turn-continuity'
import type { PaneAgents } from '../panes/pane-agents'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import { claudeHookEndsDialog } from '../program-status/claude-dialog-wait'
import type { ProgramDialog, ProgramStatusFacetStore } from '../program-status/facet-store'
import type { HeldClaudeStops } from '../program-status/held-claude-stops'
import { keepProgramBlock } from '../program-status/hook-precedence'
import type { CliWriterExecutions } from '../rows/cli-writer-executions'
import type { ConnectionWatermarks } from '../rows/connection-watermarks'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { PromptSentTelemetry } from '../rows/prompt-sent-telemetry'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusRowTiming } from '../rows/status-row-timing'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { StatusRowWriter } from '../rows/status-row-writer'
import { keepCancelledTurn } from '../turns/cancelled-turn'
import type { ClaudeHelperKills } from '../turns/claude-helper-kills'
import type { InterruptInference } from '../turns/interrupt-inference'
import type { PendingHookReads } from '../turns/pending-hook-reads'
import { keepCodexLaunchPath } from './codex-launch-path'
import { isForeignTurnHook } from './foreign-turn-hook'
import { type IncomingAgentHookEvent, withoutIngestOnlyFields } from './incoming-hook-event'
import type { StatusApplication } from './status-application'

type Row = EnrichedAgentHookEventPayload

/** Orca's own word on a row, not its agent's. */
type Restatement = {
  /** A person answered the Claude permission dialog the hold would otherwise keep. */
  settlesClaudePermission: boolean
}

function isLiveClaudeSessionClear(
  fromAgentHook: boolean,
  payload: AgentHookEventPayload,
  identity: { inheritedFromActivePane: boolean },
  rootContext: { continuesOwnerSession?: boolean },
  incoming: IncomingAgentHookEvent,
  sender: AgentProcessIdentity | undefined,
  enriched: Row
): boolean {
  return (
    fromAgentHook &&
    payload.isReplay !== true &&
    !identity.inheritedFromActivePane &&
    enriched.payload.agentType === 'claude' &&
    incoming.hookEventName === 'SessionStart' &&
    payload.payload.sessionBoundary === true &&
    payload.payload.hasEarlierTurns !== true &&
    rootContext.continuesOwnerSession === true &&
    (!enriched.agentPresence ||
      (enriched.agentPresence.agent === 'claude' &&
        (!enriched.agentPresence.process ||
          (sender !== undefined && isSameAgentProcess(enriched.agentPresence.process, sender))) &&
        (!enriched.agentPresence.session ||
          !incoming.providerSession?.id ||
          enriched.agentPresence.session === incoming.providerSession.id)))
  )
}

/** Turns one admitted report into its pane's next row: who owns the pane, whether the turn may
 *  change, and what the row keeps from the last one. */
export class AgentStatusApplier {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      commits: Pick<StatusRowCommits, 'commit'>
      writer: StatusRowWriter
      rowTiming: StatusRowTiming
      watermarks: Pick<ConnectionWatermarks, 'nextReceipt' | 'advance'>
      promptSent: Pick<PromptSentTelemetry, 'trackAccepted' | 'hearsPrompts'>
      cliWriters: Pick<CliWriterExecutions, 'derive'>
      facets: Pick<
        ProgramStatusFacetStore,
        'get' | 'claimPrompt' | 'openDialog' | 'userAttentionAt' | 'setUserAttention'
      >
      heldStops: Pick<HeldClaudeStops, 'follow' | 'forget'>
      agents: Pick<PaneAgents, 'keepsStoppedRow'>
      terminals: Pick<TerminalPaneHost, 'isStopping'>
      exits: Pick<AgentExits, 'of' | 'forget'>
      endings: Pick<AgentEndings, 'noteQuitHook'>
      reconciliation: Pick<EndedAgentReconciliation, 'reconcile'>
      pendingReads: Pick<PendingHookReads, 'cancelReply'>
      helperKills: Pick<ClaudeHelperKills, 'withShellEndWatch'>
      interrupts: Pick<InterruptInference, 'settleClaudePromptBlocked'>
    }
  ) {}

  /** Answers the pane's row after the event; undefined when no row could take it. */
  apply(
    incoming: IncomingAgentHookEvent,
    application: StatusApplication = {},
    restatement?: Restatement
  ): Row | undefined {
    if (reportsOnlyClaudeModel(incoming)) {
      const previous = this.parts.rows.get(incoming.paneKey)
      if (!previous) {
        return undefined
      }
      const next = withReportedClaudeModel(previous, incoming)
      return next === previous ? previous : this.parts.writer.writeSessionSettings(next, previous)
    }
    const applied = this.applyEvent(incoming, application, restatement)
    // Claude can still block the prompt after this hook, and its idle may already have landed.
    if (
      applied?.payload.agentType === 'claude' &&
      (application.origin ?? 'hook') === 'hook' &&
      incoming.hookEventName === 'UserPromptSubmit' &&
      this.parts.facets.claimPrompt(applied.paneKey)
    ) {
      this.parts.interrupts.settleClaudePromptBlocked(applied)
    }
    return applied
  }

  /** The dialog Claude's terminal still reports open once this event is taken in. */
  private openClaudeDialog(
    previous: Row | undefined,
    event: AgentHookEventPayload
  ): ProgramDialog | undefined {
    const dialog = this.parts.facets.openDialog(event.paneKey)
    if (dialog && claudeHookEndsDialog(previous, event, dialog)) {
      dialog.ended = true
      return undefined
    }
    return dialog
  }

  /** Orca's own restatement of a row (an inferred settle, a timer or poll republish) carries the
   *  row's evidence; only the agent's own events may name or replace the pane's owner. */
  restate(incoming: AgentHookEventPayload, settlesClaudePermission = false): Row | undefined {
    if (
      incoming.payload.state === 'done' &&
      this.parts.terminals.isStopping(incoming.paneKey) &&
      this.parts.rows.get(incoming.paneKey)?.payload.state !== 'done'
    ) {
      return undefined
    }
    return this.apply(incoming, {}, { settlesClaudePermission })
  }

  private applyEvent(
    incoming: IncomingAgentHookEvent,
    application: StatusApplication,
    restatement: Restatement | undefined
  ): Row | undefined {
    const { onAccepted, origin = 'hook', observedAt, mutationBefore } = application
    const { newRun = false, retireBinding = false, replacesEndedAgent = false } = application
    const { landHeldStop } = application
    const recordedRow = replacesEndedAgent ? undefined : this.parts.rows.get(incoming.paneKey)
    const sender = incoming.agentPresence?.process
    const rootContext = previewHookPresence(
      incoming,
      recordedRow,
      (origin === 'hook' || origin === 'launch') && !restatement,
      retireBinding,
      // A relay's owner is root proof only with the binding this link issued for the pane; its
      // PID is never probed here. Without it the baseline never displaces a record.
      incoming.connectionId
        ? incoming.rooted && needsHookRootEvidence(recordedRow, sender)
          ? 'root'
          : undefined
        : readHookProcessVerdict(this.parts.rows.state, recordedRow, {
            paneKey: incoming.paneKey,
            process: sender
          })
    )
    const { transitioned, statusAdmissionSession } = rootContext
    if (!transitioned) {
      return undefined
    }
    const {
      authorityRestartId,
      codexRosterAuthority,
      liftRestartTokenFence,
      payload: reported
    } = withoutIngestOnlyFields({ ...rootContext.event, ...transitioned })
    const payload = origin === 'hook' ? keepCodexLaunchPath(recordedRow, reported) : reported
    if (!this.parts.rows.canWrite(payload)) {
      return undefined
    }
    if (rootContext.exited) {
      this.parts.endings.noteQuitHook(payload.paneKey, incoming)
      this.parts.reconciliation.reconcile([payload.paneKey], {
        preserveResumeIdentity: true,
        endedPresence: payload.agentPresence
      })
      return undefined
    }
    const priorExit = this.parts.exits.of(payload.paneKey)
    // Use the sender's identity before transition logic can replace it with the cached owner.
    if (
      priorExit &&
      claimsPaneAfterExit({ ...payload, agentPresence: incoming.agentPresence }, priorExit)
    ) {
      this.parts.exits.forget(payload.paneKey)
    }
    const previous = replacesEndedAgent ? undefined : this.parts.rows.get(payload.paneKey)
    const rowBefore = mutationBefore ?? previous
    if (
      previous &&
      this.parts.agents.keepsStoppedRow(previous, payload, rootContext.acquired, newRun)
    ) {
      return previous
    }
    const terminalHandle =
      payload.terminalHandle ??
      (previous?.terminalHandle && sameAgentStatusTerminalOwner(previous, payload)
        ? previous.terminalHandle
        : undefined)
    const terminalOwnedPayload =
      terminalHandle === payload.terminalHandle ? payload : { ...payload, terminalHandle }
    if (previous && isForeignTurnHook(previous, terminalOwnedPayload)) {
      // A lagging Grok end or a relayed Codex side thread keeps the row, even across relay restart.
      this.parts.commits.commit(rowBefore, previous)
      return previous
    }
    // Delivery ordering and identity freshness must use the same clock across rollback.
    const now = this.parts.watermarks.nextReceipt(
      terminalOwnedPayload.connectionId,
      previous?.restoredUnconfirmed ? previous.receivedAt : undefined
    )
    const identity = resolveAgentStatusIdentity({
      existing:
        previous &&
        !rootContext.acquired &&
        sameAgentStatusTerminalOwner(previous, terminalOwnedPayload)
          ? {
              agentType: previous.payload.agentType,
              state: previous.payload.state,
              updatedAt: previous.receivedAt,
              restoredUnconfirmed: previous.restoredUnconfirmed,
              agentPresence: previous.providerSessionOnly ? undefined : rootContext.owner
            }
          : undefined,
      incoming: terminalOwnedPayload.payload.agentType,
      // Relay process presence is the host's owner verdict; scoped session bytes only compare this hook.
      incomingProcess: payload.connectionId ? undefined : sender,
      incomingSession: statusAdmissionSession,
      now
    })
    if (
      previous &&
      shouldSuppressInheritedTerminalStatus({
        inheritedFromActivePane: identity.inheritedFromActivePane
      })
    ) {
      this.parts.commits.commit(rowBefore, previous)
      return previous
    }
    this.parts.watermarks.advance(terminalOwnedPayload.connectionId, now)
    if (terminalOwnedPayload.providerSessionOnly) {
      // Identity-only replay must not fabricate status or prompt telemetry.
      onAccepted?.()
      this.parts.pendingReads.cancelReply(terminalOwnedPayload.paneKey)
      this.parts.heldStops.forget(terminalOwnedPayload.paneKey)
      return this.parts.writer.writeResumeIdentity(
        this.parts.cliWriters.derive(
          {
            ...this.parts.rowTiming.attach(terminalOwnedPayload, now),
            observation: this.parts.rowTiming.stamp(terminalOwnedPayload, origin, now)
          },
          rowBefore,
          newRun,
          sender
        ),
        rowBefore
      )
    }
    const stateReconciledPayload = reconcileCodexStatusEvent(
      this.parts.rows.state,
      terminalOwnedPayload,
      previous,
      codexRosterAuthority
    )
    if (!stateReconciledPayload) {
      return undefined
    }
    if (previous && stateReconciledPayload === previous) {
      return previous
    }
    const resumed = previous && resumedAcceptedTurn(previous, stateReconciledPayload, origin)
    if (resumed) {
      return this.parts.writer.writeResumedTurn(resumed, rowBefore, liftRestartTokenFence)
    }
    // Relay restart loses root context; child hooks must not erase persisted resume/model identity.
    const rootContextPreservingPayload = retainHookRootContext(
      stateReconciledPayload,
      previous,
      origin === 'hook',
      !!previous && sameAgentStatusTerminalOwner(previous, stateReconciledPayload),
      rootContext.returningProviderSession,
      statusAdmissionSession
    )
    const identityResolvedPayload = resolvedHookAgentType(
      rootContextPreservingPayload,
      identity.agentType
    )
    const attachedPayload = attachClaudePermissionToolUseId(previous, identityResolvedPayload)
    if (reportsOnlyComposerDraft(attachedPayload)) {
      return this.parts.writer.holdTurn(previous, attachedPayload, rowBefore)
    }
    // Resolve cancellation before permission holds adopt a replayed main-agent observation.
    const latch = resolveCancelVerdictLatch(previous, attachedPayload, Date.now())
    if (latch.hold) {
      keepCancelledTurn(this.parts.rows.state, previous, attachedPayload)
      return this.parts.writer.holdTurn(previous, attachedPayload, rowBefore)
    }
    const heldStop = this.parts.heldStops.follow(previous, latch.event, incoming, landHeldStop)
    if (heldStop === 'held') {
      onAccepted?.()
      return previous
    }
    if (heldStop === 'landed') {
      return this.applyEvent(incoming, application, restatement)
    }
    const keepsPermission =
      !restatement?.settlesClaudePermission &&
      shouldKeepClaudePermissionVisible(previous, latch.event)
    const { effectivePayload, rowOrigin } = keepProgramBlock(
      previous,
      latch.event,
      origin,
      this.parts.facets.get(latch.event.paneKey),
      origin === 'hook' && !keepsPermission
        ? this.openClaudeDialog(previous, latch.event)
        : undefined
    )
    if (previous && keepsPermission) {
      return this.parts.writer.holdClaudePermission(previous, effectivePayload, {
        rowBefore,
        onAccepted,
        onCommitted: liftRestartTokenFence
      })
    }
    if (
      effectivePayload.payload.state !== 'done' ||
      effectivePayload.payload.lastAssistantMessage
    ) {
      this.parts.pendingReads.cancelReply(effectivePayload.paneKey)
    }
    onAccepted?.()
    if (!identity.inheritedFromActivePane) {
      const { paneKey } = effectivePayload
      const isOtherPrompt = this.parts.promptSent.trackAccepted(effectivePayload, previous)
      const hearsPrompts = this.parts.promptSent.hearsPrompts(paneKey)
      const askedAt = this.parts.facets.userAttentionAt(paneKey)
      // The hook as it came: a program's dialog kept open over it hides that it was a prompt.
      if (
        askedAt !== undefined &&
        answersAsk(latch.event, previous, origin, { askedAt, hearsPrompts, isOtherPrompt })
      ) {
        this.parts.facets.setUserAttention(paneKey, null)
      }
    }
    // Acceptance settles which shells run, and pairing compares the watch.
    const pairedPayload = withPairedClaudeWork(
      previous,
      this.parts.helperKills.withShellEndWatch(
        withPermissionSettlement(
          this.parts.rows.state,
          previous,
          effectivePayload,
          restatement?.settlesClaudePermission === true
        )
      )
    )
    const enriched = this.parts.cliWriters.derive(
      {
        ...this.parts.rowTiming.attach(pairedPayload, now, observedAt, replacesEndedAgent),
        observation: this.parts.rowTiming.stamp(pairedPayload, rowOrigin, observedAt ?? now, origin)
      },
      rowBefore,
      newRun,
      sender
    )
    this.parts.rowTiming.noteTurnCompleted(enriched.paneKey, enriched.payload.turnCompletedAt)
    const fromAgentHook = origin === 'hook' && !restatement
    const sessionCleared = isLiveClaudeSessionClear(
      fromAgentHook,
      payload,
      identity,
      rootContext,
      incoming,
      sender,
      enriched
    )
    return this.parts.writer.writeNextRow(enriched, {
      rowBefore,
      onCommitted: liftRestartTokenFence,
      fromAgentHook,
      authorityRestartId: payload.isReplay === true ? undefined : authorityRestartId,
      sessionCleared
    })
  }
}

/** A prompt answers what the person was asked. A wake-up, a subagent's prompt, or a hook repeating the running turn's does not. */
function answersAsk(
  event: AgentHookEventPayload,
  previous: Row | undefined,
  origin: AgentStatusObservationOrigin,
  {
    askedAt,
    hearsPrompts,
    isOtherPrompt
  }: { askedAt: number; hearsPrompts: boolean; isOtherPrompt: boolean }
): boolean {
  if (event.isReplay === true || event.toolAgentId !== undefined) {
    return false
  }
  const startsFromRest = previous?.payload.state === 'done' && event.payload.state === 'working'
  if (origin === 'process') {
    return startsFromRest
  }
  if (origin === 'osc') {
    // An agent with hooks reports its prompts there, so starting to work alone may be a wake-up. Only hooks name a session.
    return startsFromRest && !hearsPrompts && !previous.source && !previous.providerSession
  }
  if (event.hookEventName === CLAUDE_TYPED_PROMPT_EVENT) {
    return true
  }
  if (event.hookEventName === CLAUDE_LATE_PERSON_PROMPT_EVENT) {
    // Its own turn may have asked before this landed.
    return askedAt <= (previous?.turnStartedAt ?? Infinity)
  }
  const hasNewText = event.payload.prompt !== previous?.payload.prompt
  if (event.hookEventName === CLAUDE_LATE_PROMPT_SUBMIT_EVENT) {
    // A wake-up restates the last person's text; an older relay also sends a person's prompt under this name.
    return hasNewText
  }
  return (
    event.hasExplicitPrompt === true &&
    (startsFromRest ||
      // OpenCode and Command Code have no prompt event; a new id or text is how one sent while working shows.
      ((isOtherPrompt || hasNewText) && event.payload.state === 'working') ||
      (event.source !== undefined &&
        isNewTurnEvent(event.source, event.hookEventName) &&
        // Antigravity repeats its turn event within one turn.
        (event.source !== 'antigravity' || hasNewText)))
  )
}
