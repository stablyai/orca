import { isDeepStrictEqual } from 'node:util'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalTimelineView } from '../../../native-chat/agent-session-journal/writing/journal-timeline-view'
import type {
  JournalResolvedItem,
  JournalTimelineItemResult
} from '../../../native-chat/agent-session-journal/writing/journal-timeline-resolution'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { withSavedCutOutput } from '../../../native-chat/agent-session-journal/journal-tool-output-cap'

// Old rows omit the turn ID. A sparse snapshot can also omit command classification and output.
function matchesOldCall(saved: AgentJournalToolCallItem, incoming: AgentJournalToolCallItem) {
  const prior = readRecord(saved.input)
  const next = readRecord(incoming.input)
  if (
    ['shell', 'read', 'search', 'list'].includes(saved.name) &&
    typeof prior.command === 'string' &&
    'command' in next &&
    (incoming.name === 'shell' || incoming.name === saved.name)
  ) {
    const { command, cwd } = next
    return (command == null || command === prior.command) && (cwd == null || cwd === prior.cwd)
  }
  return (
    saved.name === incoming.name &&
    (incoming.input == null || isDeepStrictEqual(saved.input, incoming.input))
  )
}

// The latest snapshot can be older than a completion already queued by the reconnect.
export function resolveCodexHelperTool(
  view: Pick<JournalTimelineView, 'itemBody'>,
  item: JournalResolvedItem
): JournalTimelineItemResult {
  const incoming = item.body
  const saved = view.itemBody(agentJournalItemKey(item.identity), 'preview')
  const write = { kind: 'resolved', item } as const
  const skip = { kind: 'dropped' } as const
  if (incoming.kind !== 'tool-call') {
    return skip
  }
  if (saved?.kind !== 'tool-call') {
    return incoming.mcpApp ? skip : write
  }
  const sameCall = saved.codexHelperTurnId
    ? saved.codexHelperTurnId === incoming.codexHelperTurnId
    : matchesOldCall(saved, incoming)
  const sameResult =
    sameCall &&
    saved.output?.digest === incoming.output?.digest &&
    saved.state === incoming.state &&
    saved.name === incoming.name &&
    isDeepStrictEqual(saved.input, incoming.input)
  // An earlier capture can finish while a later turn's snapshot is queued.
  if (incoming.mcpApp) {
    return sameResult && !saved.mcpApp ? write : skip
  }
  if (!sameCall || (!saved.output && !saved.mcpApp) || saved.state === 'running' || saved.endedAs) {
    return write
  }
  // A detached command can look failed until Codex reports its exit code.
  if (saved.state === 'failed' && saved.exitCode === undefined && incoming.exitCode !== undefined) {
    return write
  }
  // Let a matching snapshot retry an app capture lost when the helper detached.
  return sameResult && !saved.mcpApp ? { kind: 'dropped', reason: 'item-settled' } : skip
}

// Different turns can reuse a row. Never revise it just to change the turn marker.
export function codexHistoryBody(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null,
  turnId?: string
) {
  const result = withSavedCutOutput(body, saved)
  if (result.kind !== 'tool-call' || !turnId) {
    return result
  }
  const tagged = { ...result, codexHelperTurnId: turnId }
  const previous = saved?.body
  return previous?.kind === 'tool-call' &&
    previous.codexHelperTurnId !== turnId &&
    isDeepStrictEqual({ ...previous, codexHelperTurnId: turnId }, tagged)
    ? previous
    : tagged
}
