import { publishedOrcaSessionId } from '../../identity/pane-agent-identities'
import { clearAgentToolCallInputs } from '../../tool-events/agent-tool-input-cache'
import type { ClaudePaneContinuations } from '../claude/claude-pane-continuations'
import type { PaneClaudeAgentViews } from '../claude/pane-claude-agent-views'
import type { ChildWorkExpiry } from '../turns/child-work-expiry'
import type { ClaudeHelperKills } from '../turns/claude-helper-kills'
import type { OpenDialogRenewals } from './open-dialog-renewals'
import type { ProviderSessionStatusRows } from './provider-session-status-rows'
import { semanticRowsEqual, toMutationIdentity } from './status-row-comparison'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { StatusSubscribers } from './status-subscribers'
import type { TerminalHandlePanes } from './terminal-handle-panes'

type Row = EnrichedAgentHookEventPayload | null | undefined

/** A provider can carry one conversation on under a new session id. */
function continues(
  before: EnrichedAgentHookEventPayload,
  after: EnrichedAgentHookEventPayload
): boolean {
  const id = publishedOrcaSessionId(before.agentIdentity)
  return !!id && id === publishedOrcaSessionId(after.agentIdentity)
}

/** A slept agent keeps its conversation; a new session in the same pane, as after /clear, does not. */
function endsConversation(before: EnrichedAgentHookEventPayload, after: Row): boolean {
  if (before.agentPresence?.ended && !before.paneSleep) {
    return false
  }
  return (
    !after ||
    (after.agentPresence?.ended === true && !after.paneSleep) ||
    (!!before.providerSession &&
      !!after.providerSession &&
      before.providerSession.id !== after.providerSession.id &&
      !continues(before, after))
  )
}

/** Every change of a pane's row passes here, cancellations and pane moves included, so whatever
 *  follows the rows hears of it. */
export class StatusRowCommits {
  constructor(
    private readonly followers: {
      claudeContinuations: Pick<ClaudePaneContinuations, 'beforeCommit' | 'afterCommit'>
      helperKills: Pick<ClaudeHelperKills, 'followCommit'>
      childWorkExpiry: Pick<ChildWorkExpiry, 'followRow'>
      claudeViews: Pick<PaneClaudeAgentViews, 'followRow'>
      terminalHandles: Pick<TerminalHandlePanes, 'followRow'>
      providerSessionRows: Pick<ProviderSessionStatusRows, 'updatePane'>
      openDialogs: Pick<OpenDialogRenewals, 'followRow'>
      subscribers: Pick<StatusSubscribers, 'rowMutations' | 'rowEnds' | 'freshness'>
    }
  ) {}

  /** Answers whether subscribers were told of a semantic change. */
  commit(before: Row, after: Row, emit = true): boolean {
    this.followers.claudeContinuations.beforeCommit(before, after)
    this.followers.helperKills.followCommit(before, after)
    this.followers.childWorkExpiry.followRow(before, after)
    this.followers.terminalHandles.followRow(before, after)
    this.followers.openDialogs.followRow(after)
    for (const key of new Set([before?.paneKey, after?.paneKey])) {
      if (key) {
        this.followers.providerSessionRows.updatePane(key)
      }
    }
    const changed = emit && !semanticRowsEqual(before, after)
    if (changed) {
      this.followers.subscribers.rowMutations.emit({
        before: toMutationIdentity(before),
        after: toMutationIdentity(after)
      })
    }
    if (before && endsConversation(before, after)) {
      this.followers.subscribers.rowEnds.emit(before)
    }
    if (
      before &&
      (!after || after.agentPresence?.ended || before.payload.agentType !== after.payload.agentType)
    ) {
      clearAgentToolCallInputs(before.paneKey)
    }
    this.followers.claudeViews.followRow(before, after)
    this.followers.claudeContinuations.afterCommit(before, after)
    return changed
  }

  /** A Codex question, or a wait over one, keeps its row identical across hooks, so their arrival renews its freshness.
   *  Orca's own restatements, polls and replays are no evidence that the agent still runs. */
  commitApplied(before: Row, row: EnrichedAgentHookEventPayload, fromAgentHook: boolean): void {
    if (
      this.commit(before, row) ||
      !fromAgentHook ||
      !row.hookEventName ||
      row.isReplay === true ||
      row.restoredUnconfirmed === true ||
      row.providerSessionOnly === true ||
      row.payload.agentType !== 'codex' ||
      row.payload.state !== 'waiting'
    ) {
      return
    }
    this.followers.subscribers.freshness.emit({
      paneKey: row.paneKey,
      state: row.payload.state,
      receivedAt: row.receivedAt,
      observedInCurrentRuntime: true,
      ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
      ...(row.terminalHandle ? { terminalHandle: row.terminalHandle } : {})
    })
  }
}
