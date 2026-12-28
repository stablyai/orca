import { isOrchestrationMessage } from '#shared/agent-session/journal/agent-session-message-source'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import {
  agentJournalToolCallLifecycle,
  isUnverifiedEndAgentJournalToolCall,
  type AgentJournalToolCallLifecycle
} from '#shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnLifecycleState
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { parseWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { readJournalTurnOpenerRows } from '../../../../../../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  WorkerDispatchRow
} from '../../../../../orchestration/db/orchestration-records'
import { structuredWorkerSession } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerIdentityFromRow } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  readStructuredLineageJournalPage,
  STRUCTURED_JOURNAL_PAGE_LIMIT
} from '../../../../../orchestration/workers/archives/structured-worker-journal-page'
import type { StructuredChatHost } from '../../../../../session-tabs/chat/structured-chat-host-contract'

type ToolCall = { tool_name: string; status: AgentJournalToolCallLifecycle }

export function unavailableToolCalls(reason: string) {
  return { toolCallSummary: { coverage: 'unavailable' as const, reason } }
}

function ownedChat(db: OrchestrationDb, dispatch: DispatchContextRow, worker: WorkerDispatchRow) {
  const row = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)
  if (
    !row ||
    row.origin_dispatch_id !== dispatch.id ||
    row.owner_dispatch_id !== dispatch.id ||
    row.prior_owner_dispatch_ids !== '[]' ||
    (row.ownership_state !== 'owned' && row.ownership_state !== 'released') ||
    dispatch.follow_up_of_dispatch_id
  ) {
    return null
  }
  const chat = structuredWorkerIdentityFromRow(row)
  return chat?.hostScope.kind === 'local' &&
    parseWorkerTerminalHostScope(dispatch.host_scope)?.kind === 'local' &&
    chat.handle === dispatch.assignee_handle &&
    (!worker.agent_terminal_handle || chat.handle === worker.agent_terminal_handle) &&
    chat.paneKey === dispatch.assignee_pane_key &&
    chat.processIncarnation === dispatch.process_incarnation &&
    chat.sessionId === dispatch.assignee_orca_session_id &&
    chat.worktreeId === worker.worktree_id
    ? chat
    : null
}

function claudeSession(chat: { sessionId: string; worktreeId: string }) {
  const current = structuredWorkerSession(chat)
  return current.kind === 'here' &&
    current.record.provider === 'claude' &&
    current.record.providerSwitchedAtFence === undefined &&
    current.record.ownerObservation.claimStatus !== 'conflicted' &&
    current.record.location.workspaceId === chat.worktreeId
    ? current
    : null
}

type Attempt = Pick<DispatchContextRow, 'id' | 'task_id' | 'run_id'>

// A person can send a new turn in the same chat. Only the opener proves the dispatch.
function dispatchTurns(
  items: readonly AgentJournalRenderItem[],
  aliases: ReadonlyMap<string, string>,
  attempt: Attempt
) {
  const inputs = new Set<string>()
  for (const item of items) {
    const body = item.body
    if (
      body.kind !== 'message' ||
      body.role !== 'user' ||
      !isOrchestrationMessage(body.from) ||
      !isRootAgentJournalItem(item)
    ) {
      continue
    }
    const source = body.from.orchestration
    if (
      source.dispatchId === attempt.id &&
      (source.message === 'mail-notice' ||
        (source.taskId === attempt.task_id && source.runId === attempt.run_id))
    ) {
      inputs.add(item.itemId)
    }
  }
  const turns = new Map<string, AgentJournalTurnLifecycleState>()
  for (const item of items) {
    const turn = readAgentJournalTurn(item.body)
    if (
      turn?.userItemId &&
      inputs.has(aliases.get(turn.userItemId) ?? turn.userItemId) &&
      isRootAgentJournalItem(item)
    ) {
      turns.set(item.itemId, turn.state)
    }
  }
  return { turns, inputs }
}

function hasJournalGap(body: AgentJournalRenderItem['body']) {
  if (body.kind === 'message') {
    return body.blocks.some((block) => block.type === 'tool-call' || block.type === 'tool-result')
  }
  return (
    body.kind === 'status' &&
    (body.presentation === 'history-repaired' ||
      body.presentation === 'history-item-too-large' ||
      body.presentation === 'continued-outside-rewound' ||
      body.presentation === 'continued-outside')
  )
}

export async function readStructuredToolCalls(
  sessionId: string,
  attempt: Attempt,
  continued: boolean
) {
  const page = await readStructuredLineageJournalPage([sessionId])
  const host = getStructuredAgentSessionHost()
  if (!page || !host) {
    return unavailableToolCalls('The worker journal could not be read.')
  }
  // A history page can go over its requested limit to keep a sequence group together.
  const items = page.items.slice(-STRUCTURED_JOURNAL_PAGE_LIMIT)
  const { openerIds } = await readJournalTurnOpenerRows(await host.journalReads(sessionId), items)
  const { turns, inputs } = dispatchTurns(items, openerIds, attempt)
  const toolCalls: ToolCall[] = []
  const counts = { completed: 0, failed: 0, running: 0, interrupted: 0 }
  let gap = false
  for (const item of items) {
    const call = item.body
    if (call.kind !== 'tool-call') {
      // A human can steer a running dispatch without opening a new turn. After handover,
      // the turn ID alone cannot tell us which request prompted a later call.
      if (
        call.kind === 'message' &&
        call.role === 'user' &&
        isRootAgentJournalItem(item) &&
        item.turnScope?.kind === 'turn' &&
        !inputs.has(item.itemId)
      ) {
        turns.delete(item.turnScope.turnItemId)
      }
      gap ||= hasJournalGap(call)
      continue
    }
    const turnState =
      item.turnScope?.kind === 'turn' ? turns.get(item.turnScope.turnItemId) : undefined
    const status = agentJournalToolCallLifecycle(call)
    if (
      !isRootAgentJournalItem(item) ||
      !turnState ||
      // Claude can settle a turn without writing the tool's result.
      (status === 'running' && turnState !== 'running') ||
      !status ||
      !Object.hasOwn(counts, status) ||
      isUnverifiedEndAgentJournalToolCall(call) ||
      // An unseen Claude result is written under a fallback name without its original input.
      (call.name === 'tool' && call.input == null) ||
      !call.name.trim() ||
      call.name.length > 256 ||
      // History also marks rows shortened when it clips just the output.
      (item.shortened && call.name.endsWith('…')) ||
      // Claude stores a payload even for an empty result. Settlement alone can stamp a failure.
      ((status === 'completed' || status === 'failed') && !call.output)
    ) {
      gap = true
      continue
    }
    counts[status]++
    toolCalls.push({ tool_name: call.name, status })
  }
  const reason =
    page.hasOlder || items.length !== page.items.length || continued
      ? 'Only the latest journal window is shown.'
      : gap
        ? 'Some journal entries are missing or cannot verify a dispatch and outcome.'
        : undefined
  return {
    toolCallSummary: { coverage: reason ? 'partial' : 'complete', reason, ...counts } as const,
    toolCalls
  }
}

export async function readWorkerToolCalls(
  chatHost: Pick<StructuredChatHost, 'ensureStructuredAgentSessionHost'>,
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  worker: WorkerDispatchRow
) {
  if (!isStructuredWorkerHandle(dispatch.assignee_handle)) {
    return unavailableToolCalls('This worker has no supervised chat journal.')
  }
  try {
    const chat = ownedChat(db, dispatch, worker)
    if (!chat) {
      return unavailableToolCalls('No local chat belongs exclusively to this dispatch.')
    }
    await chatHost.ensureStructuredAgentSessionHost()
    const source = claudeSession(chat)
    if (!source) {
      return unavailableToolCalls('No verified local Claude chat.')
    }
    const report = await readStructuredToolCalls(
      source.sessionId,
      dispatch,
      source.lineage.length > 1
    )
    // A follow-up can take the worker while the journal is being read.
    const context = db.dispatches.getDispatchContextById(dispatch.id)
    const current = db.workerDispatches.getWorkerDispatch(dispatch.id)
    const owner = context && current && ownedChat(db, context, current)
    if (
      !owner ||
      owner.sessionId !== chat.sessionId ||
      owner.handle !== chat.handle ||
      context.task_id !== dispatch.task_id ||
      context.run_id !== dispatch.run_id ||
      claudeSession(owner)?.sessionId !== source.sessionId
    ) {
      return unavailableToolCalls('Worker ownership changed during inspection.')
    }
    return report
  } catch {
    return unavailableToolCalls('The worker journal could not be verified.')
  }
}
