import { isHistoricalProviderTimelineItem } from './provider-timeline-history'
// The writer resolves unsettled work from its selected rows, using the same terminal forms as dead-generation recovery.
// Preserve client answers and other writers’ settlements; repeated settlement writes nothing.

import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalTurnLifecycle
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalLifecycleMutationInput } from '../agent-session-journal/writing/journal-lifecycle-mutation'
import { lostLiveWorkJournalBody } from '../agent-session-journal/item-lifecycle/journal-subagent-liveness'
import {
  runningCallEnd,
  terminalAgentJournalBody
} from '../agent-session-journal/item-lifecycle/journal-terminal-settlement'
import type { JournalTimelineView } from '../agent-session-journal/writing/journal-timeline-view'
import {
  backgroundTaskFallbackText,
  isSettledBackgroundTaskState,
  normalizeBackgroundTaskState
} from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import {
  isBackgroundTaskBlock,
  type NativeChatBackgroundTaskBlock
} from '../../../shared/native-chat/native-chat-types'
import {
  agentJournalTurnRowReservedBytes,
  resolveAgentJournalTurnRowWrite
} from './agent-journal-turn-row-revision'

export type ProviderTimelineTurnEnd =
  | {
      state: 'completed' | 'interrupted'
      /** Unknown end times remain absent. */
      completedAt?: number
      outcome?: AgentJournalTurnLifecycle['outcome']
      steered?: true
      durationMs?: number
    }
  | { state: 'unverifiable' }

/** Unverifiable turns have no end/verdict; preserve canonical field order for byte-identical rows. */
export function endedProviderTimelineTurn(
  running: AgentJournalTurnLifecycle,
  end: ProviderTimelineTurnEnd
): AgentJournalTurnLifecycle {
  const { turnId, userItemId, startedAt, requestedAt } = running
  const opened = {
    ...(userItemId !== undefined ? { userItemId } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(requestedAt !== undefined ? { requestedAt } : {})
  }
  if (end.state === 'unverifiable') {
    return { turnId, state: 'unverifiable', ...opened }
  }
  return {
    turnId,
    state: end.state,
    ...(end.outcome !== undefined ? { outcome: end.outcome } : {}),
    ...(end.steered ? { steered: true as const } : {}),
    ...opened,
    ...(end.completedAt !== undefined ? { completedAt: end.completedAt } : {}),
    ...(end.durationMs !== undefined ? { durationMs: end.durationMs } : {})
  }
}

export type ProviderTimelineSettlementScope = { turnItemId: string } | 'session'

/** Without ending, settle prompts only; running tools remain the provider’s responsibility. */
export type ProviderTimelineSettlementEnding = {
  turns: readonly { identity: AgentJournalItemIdentity; itemId: string }[]
  end: ProviderTimelineTurnEnd
  /** Observed session-end time marks live subagents’ contact loss. */
  lostAt?: number
}

// A backgrounded shell completes by landing a synthetic background-result
// message, not a tool update, so its background-task block never settles on
// its own (only explicit settlement retires work). Collect those outcomes
// journal-wide and settle the matching in-flight blocks below.
function shellBackgroundOutcomes(
  view: JournalTimelineView
): Map<string, NativeChatBackgroundTaskBlock['state']> {
  const outcomes = new Map<string, NativeChatBackgroundTaskBlock['state']>()
  for (const item of view.unsettled(null)) {
    if (item.body.kind !== 'message') continue
    for (const block of item.body.blocks) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(/<background-result\b([^>]*)>/g)) {
        const attrs = match[1] ?? ''
        if (!/\bkind="shell"/.test(attrs)) continue
        const taskId = /\bid="([^"]+)"/.exec(attrs)?.[1]
        if (!taskId) continue
        const rawState = /\bstate="([^"]+)"/.exec(attrs)?.[1]
        outcomes.set(taskId, rawState === 'failed' || rawState === 'error' ? 'blocked' : 'done')
      }
    }
  }
  return outcomes
}

function settleShellBackgroundTask(
  body: AgentJournalItemBody,
  outcomes: ReadonlyMap<string, NativeChatBackgroundTaskBlock['state']>
): AgentJournalItemBody | null {
  if (body.kind !== 'message' || outcomes.size === 0) return null
  const twinText = new Map<string, string>()
  let changed = false
  const blocks = body.blocks.map((block) => {
    if (!isBackgroundTaskBlock(block)) return block
    const state = outcomes.get(block.taskId)
    if (!state || isSettledBackgroundTaskState(normalizeBackgroundTaskState(block.state))) {
      return block
    }
    const next: NativeChatBackgroundTaskBlock = { ...block, state }
    twinText.set(backgroundTaskFallbackText(block), backgroundTaskFallbackText(next))
    changed = true
    return next
  })
  if (!changed) return null
  return {
    ...body,
    blocks: blocks.map((block) =>
      block.type === 'text' ? { ...block, text: twinText.get(block.text) ?? block.text } : block
    )
  }
}

export function providerTimelineSettlement(
  view: JournalTimelineView,
  scope: ProviderTimelineSettlementScope,
  ending?: ProviderTimelineSettlementEnding,
  keep?: ReadonlySet<string>
): JournalLifecycleMutationInput[] {
  const mutations: JournalLifecycleMutationInput[] = []
  // Shell background-results land in later turns than the tasks they settle,
  // so settle those blocks journal-wide, ahead of contact-loss guessing.
  const shellSettled = new Set<string>()
  for (const item of view.unsettled(null)) {
    if (keep?.has(item.itemId)) continue
    if (scope === 'session' && isHistoricalProviderTimelineItem(item, view.item)) continue
    const settled = settleShellBackgroundTask(item.body, shellBackgroundOutcomes(view))
    const identity = settled ? parseAgentJournalItemKey(item.itemId) : null
    if (settled && identity) {
      mutations.push({
        kind: 'item',
        identity,
        body: settled,
        turnScope: item.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
      })
      shellSettled.add(item.itemId)
    }
  }
  for (const item of view.unsettled(scope === 'session' ? null : scope.turnItemId)) {
    if (shellSettled.has(item.itemId)) continue
    const { itemId, body } = item
    if (keep?.has(itemId)) {
      continue
    }
    const turnScope = item.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
    if (scope === 'session' && isHistoricalProviderTimelineItem(item, view.item)) {
      continue
    }
    const end =
      ending && body.kind === 'tool-call' && body.state === 'running'
        ? runningCallEnd(turnScope, view.itemBody, ending.end.state)
        : null
    // Background tasks/subagents outlive turns; only session end proves contact loss.
    const settled =
      terminalAgentJournalBody(body, end, scope === 'session' ? 'agentEnded' : 'turnEnded') ??
      (scope === 'session' ? lostLiveWorkJournalBody(body, ending?.lostAt) : null)
    const identity = settled ? parseAgentJournalItemKey(itemId) : null
    if (settled && identity) {
      // Omitted linkage preserves the original producer.
      mutations.push({ kind: 'item', identity, body: settled, turnScope })
    }
  }
  for (const turn of ending?.turns ?? []) {
    const ended = ending ? endedTurnRow(view, turn, ending.end) : null
    if (ended) {
      mutations.push({ kind: 'item', ...ended, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
    }
  }
  return mutations
}

export function runningProviderTimelineTurns(
  view: JournalTimelineView
): { identity: AgentJournalItemIdentity; itemId: string }[] {
  const running: { identity: AgentJournalItemIdentity; itemId: string }[] = []
  for (const item of view.unsettled(null)) {
    const identity =
      readAgentJournalTurn(item.body)?.state === 'running'
        ? parseAgentJournalItemKey(item.itemId)
        : null
    if (identity && !isHistoricalProviderTimelineItem(item, view.item)) {
      running.push({ identity, itemId: item.itemId })
    }
  }
  return running
}

function endedTurnRow(
  view: JournalTimelineView,
  turn: { identity: AgentJournalItemIdentity; itemId: string },
  end: ProviderTimelineTurnEnd
): { identity: AgentJournalItemIdentity; body: AgentJournalItemBody } | null {
  const running = readAgentJournalTurn(view.itemBody(turn.itemId) ?? undefined)
  if (running?.state !== 'running') {
    return null
  }
  const target = { identity: turn.identity }
  const write = {
    lifecycle: agentJournalTurnBody(endedProviderTimelineTurn(running, end)),
    // Recheck in revision even though the snapshot already showed running.
    onlyWhileRunning: true as const
  }
  return resolveAgentJournalTurnRowWrite(
    view,
    target,
    write,
    agentJournalTurnRowReservedBytes(target, write)
  )
}
