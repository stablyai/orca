import {
  retainClaudeLeadModel,
  retainClaudeLeadPromptCacheTtl
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import {
  type ClaudeStatusLineModel,
  readClaudeStatusLineModel
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import {
  type ClaudeStatusLinePromptCache,
  type ClaudeStatusLineRateLimits,
  type readClaudeStatusLineForm,
  readClaudeStatusLinePromptCache,
  readClaudeStatusLineRateLimits
} from '#shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { classifyClaudeTerminalAuthFailure } from '../../../claude/structured/journal/claude-auth-error-classification'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { StopReplyReads } from '../turns/stop-reply-reads'

/** Reads what Claude's status line reports besides the turn: usage windows, the live model, and the
 *  prompt cache lifetime. */
export class ClaudeStatusLineIngest {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: Pick<PaneKeyAliases, 'resolve'>
      stopReplyReads: Pick<StopReplyReads, 'supersedeModel'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      publisher: Pick<StatusPublisher, 'publish'>
      subscribers: Pick<StatusSubscribers, 'emitClaudeStatusLine'>
    }
  ) {}

  ingest(form: NonNullable<ReturnType<typeof readClaudeStatusLineForm>>): void {
    const usage = readClaudeStatusLineRateLimits(form)
    if (usage) {
      this.applyUsage(usage)
    }
    const modelReport = readClaudeStatusLineModel(form)
    if (modelReport) {
      this.applyModel(modelReport)
    }
    const cacheReport = readClaudeStatusLinePromptCache(form)
    if (cacheReport) {
      this.applyPromptCache(cacheReport)
    }
  }

  private applyUsage(statusLineEvent: ClaudeStatusLineRateLimits): void {
    const { paneKey, sessionId } = statusLineEvent
    const row = paneKey && this.parts.rows.get(this.parts.aliases.resolve(paneKey))
    if (
      row &&
      statusHarnessOf(row.payload) === 'claude' &&
      (row.payload.mainAgent?.state ?? row.payload.state) === 'done' &&
      sessionId &&
      row.providerSession?.id === sessionId &&
      // A turn refused for having no plan read no usage, so the numbers are older than its end.
      classifyClaudeTerminalAuthFailure(row.payload.mainAgent?.failure) !== 'noSubscription'
    ) {
      statusLineEvent.turnEndedAt = row.turnEndedAt ?? row.payload.turnCompletedAt
    }
    this.parts.subscribers.emitClaudeStatusLine(statusLineEvent)
  }

  /** Claude hooks name the model only at SessionStart; its statusline follows a later /model switch. */
  private applyModel(report: ClaudeStatusLineModel): void {
    const paneKey = this.parts.aliases.resolve(report.paneKey)
    const { state } = this.parts.rows
    const lead = state.claudeLeadStateByPaneKey.get(paneKey)
    // Another session's statusline must not relabel the conversation that owns the pane.
    if (!lead || state.claudeSessionOwnerByPaneKey.get(paneKey) !== report.sessionId) {
      return
    }
    this.parts.stopReplyReads.supersedeModel(paneKey)
    retainClaudeLeadModel(state, paneKey, report.model)
    const previous = this.parts.rows.get(paneKey)
    if (
      previous === undefined ||
      statusHarnessOf(previous.payload) !== 'claude' ||
      previous.payload.model === report.model
    ) {
      return
    }
    this.relabel(previous, { model: report.model })
  }

  private applyPromptCache(report: ClaudeStatusLinePromptCache): void {
    const paneKey = this.parts.aliases.resolve(report.paneKey)
    const { state } = this.parts.rows
    if (state.claudeSessionOwnerByPaneKey.get(paneKey) !== report.sessionId) {
      return
    }
    retainClaudeLeadPromptCacheTtl(state, paneKey, report.ttlMs)
    const previous = this.parts.rows.get(paneKey)
    if (
      previous?.payload.agentType !== 'claude' ||
      previous.payload.promptCacheTtlMs === report.ttlMs
    ) {
      return
    }
    this.relabel(previous, { promptCacheTtlMs: report.ttlMs })
  }

  /** Only a label changes: the row keeps its state and clocks, so no transition is reported. */
  private relabel(
    previous: NonNullable<ReturnType<HookStatusRows['get']>>,
    labels: { model?: string; promptCacheTtlMs?: number }
  ): void {
    const updated = { ...previous, payload: { ...previous.payload, ...labels } }
    if (!this.parts.rows.write(updated)) {
      return
    }
    this.parts.commits.commit(previous, updated)
    this.parts.persistence.schedule()
    this.parts.publisher.publish(updated)
  }
}
