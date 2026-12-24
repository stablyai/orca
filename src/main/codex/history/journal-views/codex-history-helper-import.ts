import {
  lessOutput,
  matchesSavedPrefix
} from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { terminalHistoryStatus } from './codex-history-source-facts'
import { extendsKeptReply } from '../../structured/journal/codex-kept-replay'
import { codexHistoryBody } from '../../structured/journal/codex-kept-tool'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads-types'
import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { KeptCodexTurn } from '../../structured/threads/codex-kept-turn-ordinals'

export type CombinedHelper = {
  commands: ReadonlyMap<string, number>
  replies: Map<string, number>
  imported: ReadonlyMap<string, number>
  saved?: ReadonlyMap<string, number>
  reads: RestoredHelperReplies['reads']
}

export type RestoredHelperReplies = {
  recover?: Map<string, number>
  turnId: string
  next: number
  positions: ReadonlyMap<string, number>
  reads: Pick<JournalSqlReads, 'codexReplies'>
}

/**
 * A helper (subagent) thread imported from Codex's history: its rows carry its producer linkage,
 * as the live translator writes them, and it has no turn rows of its own (its turns aren't drawn
 * in the chat's timeline).
 */
export type CodexHistoryHelper = {
  /** Where a turn's new rows sit, by its start (seconds): the chat's turn running then, as live. */
  turnScope: (startedAt: unknown) => AgentJournalTurnScope
  order?: ReadonlyMap<string, number>
  /** Its linkage for one of its turns: agentId, the parent that spawned it, and which run. */
  linkage: (turnId: string) => AgentJournalProducerLinkage
  /** Its ancestors' turns: a helper spawned with their context lists them first, as its own. */
  inherited?: ReadonlySet<string>
  replySlots?: ReadonlyMap<string, number>
  onReplyOrder?: (order: RestoredHelperReplies) => void
  unorderedCommand?: boolean
  onReusedCommand?: (order?: ReadonlyMap<string, number>, imported?: CombinedHelper) => void
  latest?: (timeoutMs: number) => Promise<KeptCodexTurn | undefined>
  partial?: 'snapshot' | 'empty'
}

/** A helper row's linkage: its real parent, and a saved row keeps the run the live one named. */
export function codexHelperRowLinkage(
  helper: CodexHistoryHelper,
  turnId: string,
  saved: Pick<AgentJournalRenderItem, 'attempt'> | null
): AgentJournalProducerLinkage {
  const { attempt, ...linkage } = helper.linkage(turnId)
  const run = saved ? saved.attempt : attempt
  return { ...linkage, ...(run !== undefined ? { attempt: run } : {}) }
}

// When turns share an item ID, the earlier invocation cannot supply the next one's inputs.
export function newHelperInvocation(
  saved: AgentJournalRenderItem | null,
  item: CodexThreadItem,
  turnId?: string
) {
  const body = saved?.body
  if (
    !saved?.agentId ||
    body?.kind !== 'tool-call' ||
    !body.codexHelperTurnId ||
    !turnId ||
    body.codexHelperTurnId === turnId
  ) {
    return undefined
  }
  if (item.type === 'mcpToolCall' && body.mcpIdentity) {
    return item.server && item.tool && item.status !== 'inProgress' ? item : null
  }
  if (
    item.type === 'commandExecution' &&
    typeof item.command === 'string' &&
    item.status !== 'inProgress'
  ) {
    return item
  }
  return undefined
}

export function acceptsOutputChange(
  saved: AgentJournalToolCallItem,
  output: string | null,
  preview: boolean
) {
  return (
    saved.state === 'running' ||
    preview ||
    (saved.codexHelperSnapshot && saved.output && output?.startsWith(saved.output.head))
  )
}

function canExtendSnapshot(previous: AgentJournalItemBody, body: AgentJournalItemBody) {
  if (previous.kind === 'tool-call' && body.kind === 'tool-call' && previous.output) {
    if (previous.state !== 'running') {
      return !!previous.codexHelperPreview
    }
    return body.state !== 'running' || !!body.output?.head.startsWith(previous.output.head)
  }
  if (previous.kind !== 'message') {
    return previous.kind !== 'diff'
  }
  return extendsKeptReply(previous, body)
}

export function historyBody(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null,
  turn: string,
  helper: CodexHistoryHelper | undefined,
  source: CodexThreadItem | undefined,
  adopt: Map<string, string>
) {
  const previous = saved?.body
  if (helper && previous) {
    if (helper.partial && !canExtendSnapshot(previous, body)) {
      return previous
    }
    // A later snapshot may already have supplied the end of this answer.
    if (extendsKeptReply(body, previous) && !extendsKeptReply(previous, body)) {
      return previous
    }
  }
  const type = source?.type
  const command = type === 'commandExecution'
  const owner = previous?.kind === 'tool-call' && previous.codexHelperTurnId
  if (helper && owner && owner !== turn) {
    const earlier = helper.order?.get(owner)
    const current = helper.order?.get(turn)
    if (
      (earlier === undefined || current === undefined) &&
      body.kind === 'tool-call' &&
      (previous.mcpIdentity || command)
    ) {
      if (command) {
        helper.unorderedCommand = true
      }
      return previous
    }
    if ((earlier ?? (previous.output ? Infinity : -1)) >= (current ?? 0)) {
      return previous
    }
    helper.onReusedCommand?.(helper.order)
  }
  const result = codexHistoryBody(body, saved, helper && turn, adopt)
  if (
    helper &&
    result !== saved?.body &&
    result.kind === 'tool-call' &&
    result.state !== 'running' &&
    (command || type === 'mcpToolCall' || type === 'dynamicToolCall') &&
    (helper.partial || (!command && source?.arguments === undefined && !result.output))
  ) {
    // Absence means the arguments are still unknown. An explicitly empty object normalizes to null.
    const omitted =
      !previous ||
      (previous.kind === 'tool-call' &&
        previous.codexHelperSnapshot &&
        previous.input === undefined)
    if (!command && omitted && source?.arguments === undefined) {
      delete result.input
    }
    const prior = saved?.body
    if (
      prior?.kind === 'tool-call' &&
      prior.state === 'running' &&
      prior.output &&
      lessOutput(prior.output, result.output) &&
      (!result.output || matchesSavedPrefix(prior.output, result.output.head))
    ) {
      return {
        ...result,
        output: prior.output,
        codexHelperPreview: true as const,
        codexHelperSnapshot: true as const
      }
    }
    return { ...result, codexHelperSnapshot: true as const }
  }
  return result
}

export async function restoreLatestHelperTurn(
  helper: CodexHistoryHelper,
  order: string[],
  returned: Record<string, unknown>[],
  deadline: number
) {
  const turn = await helper.latest?.(deadline - Date.now())
  if (!turn || !terminalHistoryStatus(turn.status) || helper.inherited?.has(turn.turnId)) {
    return
  }
  const snapshot = { ...turn, id: turn.turnId }
  order.push(turn.turnId)
  returned.push(snapshot)
  return snapshot
}
