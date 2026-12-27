import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import { agentStatusTakesTypedInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyOutputIngestion, PtyOutputIngestionDeps } from './pty-output-ingestion-contract'
import { notePermissionWait, noteStatusStart, outdateHookRows } from './pty-title-status-clocks'

type ObservedTitle = {
  normalizedTitle: string
  /** What the records keep: null for a title that only names the agent. */
  recordedTitle: string | null
  identityOnly: boolean
  /** No title was observed, only a status: title evidence, clocks and display stay as they are. */
  statusOnly: boolean
  agentStatus: AgentStatus | null
  observedLive: boolean
}

/** Writes an observed title and the status it shows to the terminal and its panes, and tells who waits on it. */
export class ObservedTerminalTitles {
  constructor(private readonly deps: PtyOutputIngestionDeps) {}

  /** True when what the PTY shows changed: its record, or its display-only clear. `options.status`
   *  was reported some other way, so the title is not classified; `deliverPendingMail` is false when
   *  the caller owns a filtered delivery batch. */
  apply(...args: Parameters<PtyOutputIngestion['applyTrackedPtyTitle']>): boolean {
    const [ptyId, rawTitle, normalizedTitle, meta, options = {}] = args
    const { statusOnly = false, status, deliverPendingMail = true, observedLive = true } = options
    const { records, output, agents, input, mail } = this.deps
    if (meta?.staleWorkingTitleClear) {
      return this.clearStaleWorkingTitle(ptyId, rawTitle, normalizedTitle)
    }
    if (!statusOnly) {
      output.observeClaudeTerminalEvidence(ptyId, { kind: 'title', title: rawTitle })
    }
    // The raw title decides the status, the normalized one is kept, so a spinner does not churn (#7880).
    // An identity-only cursor title is shown but proves no activity (#10258).
    const identityOnly = output.isLiveCursorNativeTitle(rawTitle, meta)
    const observed: ObservedTitle = {
      normalizedTitle,
      recordedTitle: this.recordedTitle(ptyId, normalizedTitle, statusOnly, identityOnly),
      identityOnly,
      statusOnly,
      agentStatus: agents.screenIdle.settle(
        ptyId,
        status ?? (identityOnly ? null : output.classifyPtyTitleStatus(ptyId, rawTitle))
      ),
      observedLive
    }
    // Why before retiring the clear: the lifecycle counts a turn from the status the clear showed.
    input.agentPromptLifecycles.record(ptyId, observed.agentStatus)
    const pty = records.ptysById.get(ptyId)
    const { changed, takesInput } = pty
      ? this.recordOnPty(ptyId, pty, observed)
      : { changed: false, takesInput: false }
    this.tellMail(ptyId, observed.agentStatus)
    this.recordOnLeaves(ptyId, observed)
    if (takesInput && deliverPendingMail) {
      mail.deliverPendingMessagesForPty(ptyId)
    }
    return changed
  }

  /** Re-classifies the PTY under new program activity; on null the title's own glyph decides again. */
  applyProgramActivity(ptyId: string, activity: AgentStatus | null): void {
    const { records, output } = this.deps
    const entry = output.titleTrackers.get(ptyId)
    if (!entry) {
      return
    }
    entry.programActivity = activity
    output.observeClaudeTerminalEvidence(ptyId, { kind: 'activity', status: activity })
    const pty = records.ptysById.get(ptyId)
    if (activity === null && pty?.lastExplicitAgentStatus?.programAtRest) {
      // The at-rest claim was the program's; a later agent in this pane must earn its own.
      const { programAtRest: _ended, ...status } = pty.lastExplicitAgentStatus
      pty.lastExplicitAgentStatus = status
    }
    // A stale-spinner clear stands for the title it replaced, so a dead spinner is not revived.
    // Programs that never set a title still report their status here.
    const title = entry.lastTitle ?? { raw: '', normalized: '' }
    const raw = pty?.titleDisplayClear?.title ?? title.raw
    const changed = this.apply(ptyId, raw, title.normalized, undefined, { statusOnly: true })
    // The chunk's session-tab fan-out carries the new status to mobile.
    if (changed && entry.applyingChunk) {
      entry.chunkTouchedSessionTabs = true
    }
  }

  /** A stale-working clear is a guess for display, never proof that the agent is ready: the recorded
   *  title and status stay, and nobody waiting on them is told. */
  private clearStaleWorkingTitle(
    ptyId: string,
    rawTitle: string,
    normalizedTitle: string
  ): boolean {
    const { records, output, agents, workers } = this.deps
    const pty = records.ptysById.get(ptyId)
    if (!pty) {
      return false
    }
    const nativeStatus = pty.lastAgentStatus
    const clearedStatus = output.classifyPtyTitleStatus(ptyId, rawTitle)
    const observedAt = records.nextTitleObservationSequence()
    const previousTitle = pty.titleDisplayClear?.title ?? pty.lastOscTitle
    pty.titleDisplayClear = { title: normalizedTitle, observedAt, observedAtEpochMs: Date.now() }
    if (nativeStatus === 'working' && clearedStatus === null) {
      workers.confirmPtyAgentExit(ptyId, true)
    }
    if (nativeStatus === clearedStatus) {
      return previousTitle !== normalizedTitle
    }
    output.onTitleAgentStatusChanged()
    const refresh = agents.ptyForegroundAgent.refresh(ptyId, observedAt)
    if (agents.shouldDelayPtyBackedMobileSnapshotForForegroundAgent(pty, normalizedTitle)) {
      agents.ptyForegroundAgent.delaySnapshot(ptyId, observedAt, refresh)
      return false
    }
    return true
  }

  private recordedTitle(
    ptyId: string,
    normalizedTitle: string,
    statusOnly: boolean,
    identityOnly: boolean
  ): string | null {
    if (statusOnly) {
      return this.deps.records.ptysById.get(ptyId)?.lastOscTitle ?? null
    }
    return identityOnly ? null : normalizedTitle
  }

  private recordOnPty(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord,
    observed: ObservedTitle
  ): { changed: boolean; takesInput: boolean } {
    const { records, output, agents, input, workers } = this.deps
    const { normalizedTitle, recordedTitle, identityOnly, statusOnly, agentStatus, observedLive } =
      observed
    const prevStatus = pty.lastAgentStatus
    const prevTitle = pty.lastOscTitle
    const takesInput = startsTakingInput(pty, observed)
    const observedAt = records.nextTitleObservationSequence()
    const observedAtEpochMs = identityOnly ? null : Date.now()
    // A fresh title retires a stale-working display clear, so the row shows the agent again.
    const retiresDisplayClear = !statusOnly && pty.titleDisplayClear != null
    const retiredDisplayTitle = pty.titleDisplayClear?.title
    if (!statusOnly) {
      pty.titleDisplayClear = null
      pty.lastOscTitle = recordedTitle
      pty.lastOscTitleAt = identityOnly ? null : observedAt
      pty.lastOscTitleEpochMs = observedAtEpochMs
    }
    pty.lastAgentStatus = agentStatus
    pty.lastAgentStatusObservedLive = observedLive
    if (prevStatus === 'working' && agentStatus === null) {
      workers.confirmPtyAgentExit(ptyId, true)
    }
    const statusChanged = prevStatus !== agentStatus
    const change = {
      from: prevStatus,
      to: agentStatus,
      titleBlocksHooks: identityOnly || terminalTitleBlocksExplicitAgentStatus(recordedTitle),
      observedAtEpochMs
    }
    notePermissionWait(pty, change)
    noteStatusStart(pty, change)
    if (statusChanged || retiresDisplayClear) {
      output.onTitleAgentStatusChanged()
    }
    outdateHookRows(pty, change)
    if (!statusOnly && identityOnly) {
      pty.managementTitle = null
      pty.managementTitleAt = null
    } else if (!statusOnly) {
      agents.setPtyManagementTitleFromObservedTitle(pty, normalizedTitle, observedAt)
    }
    const recordChanged = prevTitle !== recordedTitle || statusChanged
    // Idle to idle too: the title can go from only naming the agent to showing it at rest. Unchanged
    // repaints and answered permissions are left out, so they do not scan the tail again.
    if (agentStatus === 'idle' && prevStatus !== 'permission' && recordChanged) {
      input.resolvePtyTuiIdleWaiters(pty, ptyId)
    }
    // Retiring a display clear changes the shown title even when the title and status repeat.
    const changed = recordChanged || (retiresDisplayClear && retiredDisplayTitle !== recordedTitle)
    const waitsForForeground = this.refreshForeground(ptyId, pty, {
      normalizedTitle,
      observedAt,
      statusChanged,
      changed
    })
    return { changed: changed && !waitsForForeground, takesInput }
  }

  /** Asks who is in front. True when the phones' snapshot waits for the answer: published now, the
   *  row would flicker. */
  private refreshForeground(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord,
    title: {
      normalizedTitle: string
      observedAt: number
      statusChanged: boolean
      changed: boolean
    }
  ): boolean {
    const { agents } = this.deps
    const { ptyForegroundAgent } = agents
    const delaysSnapshot =
      title.changed &&
      agents.shouldDelayPtyBackedMobileSnapshotForForegroundAgent(pty, title.normalizedTitle)
    let refresh: Promise<boolean> | undefined
    // Only a new status asks: spinner frames change the title every tick.
    if (title.statusChanged) {
      refresh = ptyForegroundAgent.refresh(ptyId, title.observedAt)
    } else if (delaysSnapshot) {
      refresh = ptyForegroundAgent.getPending(ptyId, title.observedAt)
    }
    if (!refresh || !delaysSnapshot) {
      return false
    }
    ptyForegroundAgent.delaySnapshot(ptyId, title.observedAt, refresh)
    return true
  }

  private tellMail(ptyId: string, agentStatus: AgentStatus | null): void {
    const { orchestrationMailboxPointerDelivery } = this.deps.mail
    if (agentStatus === 'working' || agentStatus === 'permission') {
      orchestrationMailboxPointerDelivery.observeAgentWorking(ptyId)
    } else if (agentStatus === 'idle') {
      orchestrationMailboxPointerDelivery.observeAgentIdle(ptyId)
    }
  }

  private recordOnLeaves(
    ptyId: string,
    { recordedTitle, identityOnly, statusOnly, agentStatus, observedLive }: ObservedTitle
  ): void {
    const { records } = this.deps
    for (const leaf of records.getLeavesForPty(ptyId)) {
      // Shell titles are kept too: they are what clears a stale working state (#1437).
      if (!statusOnly) {
        leaf.lastOscTitle = recordedTitle
        leaf.lastOscTitleAt = identityOnly ? null : records.nextTitleObservationSequence()
      }
      leaf.lastAgentStatus = agentStatus
      leaf.lastAgentStatusObservedLive = observedLive
    }
  }
}

/** Mail goes to a terminal taking input, at rest or mid-turn, so it is offered when that starts (the
 *  first live status after a seed or respawn included), and again on a new idle title (#12536). */
function startsTakingInput(
  pty: RuntimePtyWorktreeRecord,
  { recordedTitle, statusOnly, agentStatus }: ObservedTitle
): boolean {
  return (
    agentStatusTakesTypedInput(agentStatus) &&
    (pty.lastAgentStatus !== agentStatus ||
      !pty.lastAgentStatusObservedLive ||
      (agentStatus === 'idle' && !statusOnly && pty.lastOscTitle !== recordedTitle))
  )
}
