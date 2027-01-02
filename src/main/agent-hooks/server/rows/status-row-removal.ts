import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { RefusedPaneResume } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { LaunchAuthority } from '../panes/launch-authority'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import type { HeldClaudeStops } from '../program-status/held-claude-stops'
import type { PendingHookReads } from '../turns/pending-hook-reads'
import type { HookStatusRows } from './hook-status-rows'
import type { PromptSentTelemetry } from './prompt-sent-telemetry'
import { retainedProviderSessionRow } from './retained-provider-session-row'
import type { RuntimeObservedPanes } from './runtime-observed-panes'
import type { StatusRowCommits } from './status-row-commits'
import type { StatusRowTiming } from './status-row-timing'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { StatusSubscribers } from './status-subscribers'

/** Takes a pane's row away without ending the live agent behind it. */
export class StatusRowRemoval {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: Pick<PaneKeyAliases, 'resolve'>
      facets: Pick<ProgramStatusFacetStore, 'setUserAttention'>
      tmuxStatus: Pick<TmuxPaneStatus, 'deleteSelected'>
      rowTiming: Pick<StatusRowTiming, 'forgetTurn'>
      heldStops: Pick<HeldClaudeStops, 'forget'>
      launchAuthority: Pick<LaunchAuthority, 'forgetCommitment' | 'forgetObservation'>
      observedPanes: Pick<RuntimeObservedPanes, 'forget'>
      promptSent: Pick<PromptSentTelemetry, 'forget'>
      pendingReads: Pick<PendingHookReads, 'cancel'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      subscribers: Pick<StatusSubscribers, 'drops' | 'emitPaneCleared' | 'emitPaneClearedToWindow'>
    }
  ) {}

  /** Dismiss the row while preserving the live agent's caches; PTY teardown uses PaneStatusTeardown. */
  drop(
    paneKey: string,
    /** Structured sessions store resume identity elsewhere and opt out. */
    options?: { preserveResumeIdentity?: boolean }
  ): void {
    const deleted = this.delete(paneKey, { preserveAuthority: true })
    if (!deleted) {
      return
    }
    const retained =
      options?.preserveResumeIdentity === false ? null : retainedProviderSessionRow(deleted)
    if (retained) {
      this.parts.rows.write(retained, 'main-status-cleanup')
    }
    this.parts.commits.commit(deleted, retained)
    this.parts.persistence.schedule()
    this.parts.subscribers.drops.emit(deleted.paneKey)
  }

  /** Forgets the row and what follows it; the caller commits the change. */
  delete(
    paneKey: string,
    options?: { preserveAuthority?: boolean }
  ): EnrichedAgentHookEventPayload | null {
    const resolvedPaneKey = this.parts.aliases.resolve(paneKey)
    const existing = this.parts.rows.get(resolvedPaneKey)
    if (!existing) {
      return this.parts.tmuxStatus.deleteSelected(resolvedPaneKey) ?? null
    }
    this.parts.rows.delete(resolvedPaneKey)
    // The pane's next agent was never asked about.
    this.parts.facets.setUserAttention(resolvedPaneKey, null)
    this.parts.rowTiming.forgetTurn(resolvedPaneKey)
    this.parts.heldStops.forget(resolvedPaneKey)
    if (!options?.preserveAuthority) {
      this.parts.launchAuthority.forgetCommitment(resolvedPaneKey)
    }
    this.parts.pendingReads.cancel(resolvedPaneKey)
    this.parts.observedPanes.forget(resolvedPaneKey)
    this.parts.launchAuthority.forgetObservation(resolvedPaneKey)
    if (existing.payload.state === 'done') {
      this.parts.promptSent.forget(resolvedPaneKey)
    }
    return existing
  }

  /** The host refused `paneKey`'s saved resume because a native chat is its conversation's home:
   *  forget the pane's claim here, with no resumable remnant, and tell renderers to forget theirs. */
  forgetRefusedPaneResume(paneKey: string, refused: RefusedPaneResume): void {
    // A moved pane's row, and the renderer's state for it, live under its owner's key.
    const ownerKey = this.parts.aliases.resolve(paneKey)
    const row = this.parts.rows.get(ownerKey)
    const clear = { paneKey: ownerKey, refusedResume: refused }
    if (
      row &&
      refused.expectedStatus &&
      row.receivedAt <= refused.expectedStatus.receivedAt &&
      row.stateStartedAt === refused.expectedStatus.stateStartedAt &&
      conversationAgentOf(row.payload.agentType, row.payload.harness) === refused.agent &&
      agentProviderSessionsEqual(refused.agent, row.providerSession, refused.providerSession)
    ) {
      this.drop(ownerKey, { preserveResumeIdentity: false })
      this.parts.subscribers.emitPaneCleared(clear)
      return
    }
    // Renderers only: the pane's row is another conversation's, which other subscribers keep.
    this.parts.subscribers.emitPaneClearedToWindow(clear)
  }
}
