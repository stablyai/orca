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
import { digestPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { JournalRetainedOutput } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import { withSavedCutOutput } from '../../../native-chat/agent-session-journal/journal-tool-output-cap'

export type CodexHelperToolWrite = JournalResolvedItem & {
  kind: 'codex-kept-tool'
  capture?: boolean
  retainedRevision?: number
}

export type CodexHelperToolDrop = {
  kind: 'dropped'
  reason?: 'item-settled'
  settlementId?: string
  retainedOutput?: JournalRetainedOutput
}

function isCommand(call: AgentJournalToolCallItem) {
  return (
    ['shell', 'read', 'search', 'list'].includes(call.name) &&
    typeof readRecord(call.input).command === 'string'
  )
}

// Old rows omit the turn ID. A sparse snapshot can also omit command classification and output.
function matchesOldCall(saved: AgentJournalToolCallItem, incoming: AgentJournalToolCallItem) {
  const prior = readRecord(saved.input)
  const next = readRecord(incoming.input)
  if (
    isCommand(saved) &&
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
  view: Pick<JournalTimelineView, 'item' | 'settlementValue' | 'storedTextJsonBytes'>,
  item: CodexHelperToolWrite
): JournalTimelineItemResult {
  const incoming = item.body
  const id = agentJournalItemKey(item.identity)
  const row = view.item(id, 'stored')
  const saved = row?.body
  const write = { kind: 'resolved', item } as const
  const skip = { kind: 'dropped' } as const
  if (incoming.kind !== 'tool-call') {
    return skip
  }
  if (!row || saved?.kind !== 'tool-call') {
    return incoming.mcpApp ? skip : write
  }
  // Bind an untagged result once, without rewriting its blob. A new revision invalidates the binding.
  const key = saved.codexHelperTurnId
    ? undefined
    : `codex-kept-tool:${digestPayload(JSON.stringify([row.itemId, row.revision]))}`
  const owner = key ? view.settlementValue?.(key) : saved.codexHelperTurnId
  const sameCall = owner ? owner === incoming.codexHelperTurnId : matchesOldCall(saved, incoming)
  const sameTool =
    (item.capture || incoming.mcpApp) &&
    sameCall &&
    saved.state === incoming.state &&
    saved.name === incoming.name &&
    isDeepStrictEqual(saved.input, incoming.input)
  const sameResult = sameTool && saved.output?.digest === incoming.output?.digest
  if (incoming.mcpApp) {
    if (!sameTool || saved.mcpApp) {
      return skip
    }
    if (item.retainedRevision !== undefined) {
      if (row.revision !== item.retainedRevision) {
        return skip
      }
      const body = view.item(id)?.body
      return body?.kind === 'tool-call' && body.output
        ? { kind: 'resolved', item: { ...item, body: { ...incoming, output: body.output } } }
        : skip
    }
    return sameResult ? write : skip
  }
  if (!sameCall || (!saved.output && !saved.mcpApp) || saved.state === 'running' || saved.endedAs) {
    return write
  }
  // A turn end can mark a streaming command failed before Codex sends its final output.
  if (saved.state === 'failed' && saved.exitCode === undefined) {
    if (
      incoming.exitCode !== undefined ||
      (!saved.codexHelperTurnId && incoming.output && isCommand(saved))
    ) {
      return write
    }
  }
  const result: CodexHelperToolDrop = { kind: 'dropped' }
  if (key && !owner && incoming.codexHelperTurnId) {
    result.settlementId = `${key}:${incoming.codexHelperTurnId}`
  }
  // A structured MCP result can supply its app without repeating the saved text.
  if (item.capture && sameTool && !saved.mcpApp && (sameResult || !incoming.output)) {
    result.reason = 'item-settled'
    if (!incoming.output && saved.output) {
      result.retainedOutput = {
        revision: row.revision,
        bytes:
          Buffer.byteLength(JSON.stringify({ output: saved.output })) +
          (view.storedTextJsonBytes?.(row) ?? 0)
      }
    }
  }
  return result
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
