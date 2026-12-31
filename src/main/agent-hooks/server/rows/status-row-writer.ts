import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { withReportedComposerDraft } from '#shared/agent-hook-listener/providers/pi-family/reported-composer-draft'
import { withHeldChildWaitMainAgent } from '../claude/claude-permission-rows'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { HookStatusRows } from './hook-status-rows'
import type { RuntimeObservedPanes } from './runtime-observed-panes'
import type { StatusPublisher } from './status-publisher'
import type { StatusRowCommits } from './status-row-commits'
import type { EnrichedAgentHookEventPayload } from './status-row-types'

type Row = EnrichedAgentHookEventPayload

type RowWrite = {
  /** The row subscribers last saw. */
  rowBefore: Row | undefined
  onCommitted?: () => void
}

/** Writes the row an event led to, then tells its followers, the saved file and readers, in that order. */
export class StatusRowWriter {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'write'>
      observedPanes: Pick<RuntimeObservedPanes, 'observe' | 'forget'>
      commits: Pick<StatusRowCommits, 'commit' | 'commitApplied'>
      persistence: Pick<StatusPersistence, 'schedule'>
      waitReasons?: Pick<PaneWaitReasons, 'onRowTransition'>
      publisher: Pick<StatusPublisher, 'publish'>
    }
  ) {}

  writeNextRow(
    row: Row,
    {
      rowBefore,
      onCommitted,
      fromAgentHook,
      authorityRestartId,
      sessionCleared
    }: RowWrite & {
      fromAgentHook: boolean
      authorityRestartId?: string
      sessionCleared?: boolean
    }
  ): Row | undefined {
    // Other restored children can still hold the aggregate open; keep liveness reconciliation eligible.
    if (row.restoredUnconfirmed) {
      this.parts.observedPanes.forget(row.paneKey)
    } else {
      this.parts.observedPanes.observe(row.paneKey)
    }
    if (!this.parts.rows.write(row)) {
      return undefined
    }
    this.parts.waitReasons?.onRowTransition(row.paneKey, rowBefore, row, {
      hookEventName: row.hookEventName,
      isReplay: row.isReplay,
      sessionCleared
    })
    onCommitted?.()
    this.parts.commits.commitApplied(rowBefore, row, fromAgentHook)
    // Structured rows serialize nothing; skip the persistence walk for streaming chat updates.
    if (!row.structuredHost) {
      this.parts.persistence.schedule()
    }
    this.parts.publisher.publish(
      authorityRestartId || sessionCleared
        ? {
            ...row,
            ...(authorityRestartId ? { authorityRestartId } : {}),
            ...(sessionCleared ? { sessionCleared: true as const } : {})
          }
        : row
    )
    return row
  }

  /** A provider session with no status of its own: it claims no live work. */
  writeResumeIdentity(row: Row, rowBefore: Row | undefined): Row | undefined {
    this.parts.observedPanes.forget(row.paneKey)
    return this.writeSessionSettings(row, rowBefore)
  }

  /** The row keeps its turn and times; only what a resume replays changed. */
  writeSessionSettings(row: Row, rowBefore: Row | undefined): Row | undefined {
    if (!this.parts.rows.write(row)) {
      return undefined
    }
    this.parts.commits.commit(rowBefore, row)
    this.parts.persistence.schedule()
    this.parts.publisher.publish(row)
    return row
  }

  /** A replayed prompt of the accepted turn: the row resumes it, and no reader sees a transition. */
  writeResumedTurn(
    resumed: Row,
    rowBefore: Row | undefined,
    onCommitted: (() => void) | undefined
  ): Row | undefined {
    if (!this.parts.rows.write(resumed)) {
      return undefined
    }
    onCommitted?.()
    this.parts.observedPanes.observe(resumed.paneKey)
    this.parts.commits.commit(rowBefore, resumed)
    this.parts.persistence.schedule()
    return resumed
  }

  /** The row keeps its turn and times; the event may still say what Pi's input box holds. */
  holdTurn(
    previous: Row | undefined,
    event: AgentHookEventPayload,
    rowBefore: Row | undefined
  ): Row | undefined {
    const held = previous && withReportedComposerDraft(previous, event)
    if (held && held !== previous) {
      if (!this.parts.rows.write(held)) {
        return undefined
      }
      this.parts.persistence.schedule()
    }
    this.parts.commits.commit(rowBefore, held)
    return held
  }

  /** An open Claude permission dialog keeps the row; the event may still add main-agent progress. */
  holdClaudePermission(
    previous: Row,
    incoming: AgentHookEventPayload,
    { rowBefore, onAccepted, onCommitted }: RowWrite & { onAccepted?: () => void }
  ): Row | undefined {
    const held = withHeldChildWaitMainAgent(previous, incoming)
    // Child prompts preserve main-agent progress and its paired shell evidence; the main agent's own waits do not.
    if (previous.toolAgentId) {
      onAccepted?.()
    }
    if (held !== previous) {
      if (!this.parts.rows.write(held)) {
        return undefined
      }
      if (previous.toolAgentId) {
        onCommitted?.()
      }
      this.parts.persistence.schedule()
    } else if (previous.toolAgentId) {
      onCommitted?.()
    }
    this.parts.commits.commit(rowBefore, held)
    // Pushed readers need main-agent changes already visible in snapshots.
    if (held.payload !== previous.payload) {
      this.parts.publisher.publish(held)
    }
    return held
  }
}
