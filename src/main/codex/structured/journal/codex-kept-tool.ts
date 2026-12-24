import { isDeepStrictEqual } from 'node:util'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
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
import {
  digestPayload,
  utf8Head
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { codexToolTurnKey } from '../../../native-chat/agent-session-journal/journal-codex-tool-turn'
import type { JournalRetainedOutput } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import {
  isCapCut,
  matchesSavedPrefix,
  withSavedCutOutput
} from '../../../native-chat/agent-session-journal/journal-tool-output-cap'

export type CodexHelperToolWrite = JournalResolvedItem & {
  kind: 'codex-kept-tool'
  capture?: boolean | string
  hasArguments?: boolean
  retainedRevision?: number
}

export type CodexHelperToolResult = { retainedOutput?: JournalRetainedOutput }

export type CodexHelperToolDrop = CodexHelperToolResult & {
  kind: 'dropped'
  reason?: 'item-settled'
  settlementId?: string
}

const commands = ['shell', 'read', 'search', 'list']
function isCommand(call: AgentJournalToolCallItem) {
  return commands.includes(call.name) && typeof readRecord(call.input).command === 'string'
}

// Old rows omit the turn ID. A sparse snapshot can also omit command classification and output.
function matchesOldCall(saved: AgentJournalToolCallItem, incoming: AgentJournalToolCallItem) {
  const prior = readRecord(saved.input)
  const next = readRecord(incoming.input)
  if (
    isCommand(saved) &&
    'command' in next &&
    (incoming.name === 'shell' ||
      incoming.name === saved.name ||
      (saved.name === 'shell' && isCommand(incoming)))
  ) {
    const { command, cwd } = next
    const sameDirectory = cwd == null || prior.cwd == null || cwd === prior.cwd
    return (command == null || command === prior.command) && sameDirectory
  }
  return (
    saved.name === incoming.name &&
    (incoming.input == null || isDeepStrictEqual(saved.input, incoming.input))
  )
}

// The latest snapshot can be older than a completion already queued by the reconnect.
export function resolveCodexHelperTool(
  view: Pick<
    JournalTimelineView,
    'item' | 'settlementValue' | 'storedTextJsonBytes' | 'storedOutputTruncated'
  >,
  item: CodexHelperToolWrite,
  reservedBytes: number
): JournalTimelineItemResult {
  const incoming = item.body
  const id = agentJournalItemKey(item.identity)
  const row = view.item(id, 'stored')
  const saved = row?.body
  const write = { kind: 'resolved', item } as const
  const skip = { kind: 'dropped' } as const
  if (
    incoming.kind !== 'tool-call' ||
    (item.retainedRevision !== undefined && row?.revision !== item.retainedRevision)
  ) {
    return skip
  }
  const snapshot = () =>
    isCommand(incoming)
      ? { ...write, item: { ...item, body: { ...incoming, codexHelperSnapshot: true as const } } }
      : write
  if (!row || saved?.kind !== 'tool-call') {
    return incoming.mcpApp ? skip : snapshot()
  }
  // Bind an untagged result once, without rewriting its blob. A new revision invalidates the binding.
  const key = saved.codexHelperTurnId ? undefined : codexToolTurnKey(row)
  const owner = key ? view.settlementValue?.(key) : saved.codexHelperTurnId
  const changed = typeof item.capture === 'string' && saved.mcpApp?.resourceUri !== item.capture
  const compatible =
    !(item.hasArguments && incoming.input == null && saved.input != null) &&
    !(changed && saved.mcpApp) &&
    (saved.state === incoming.state || (saved.exitCode == null && isCommand(saved))) &&
    (saved.exitCode == null || incoming.exitCode == null || saved.exitCode === incoming.exitCode)
  const turnId = incoming.codexHelperTurnId
  const sameCall = owner ? owner === turnId : compatible && matchesOldCall(saved, incoming)
  const sameName = sameCall && saved.state === incoming.state && saved.name === incoming.name
  const sameTool = sameName && isDeepStrictEqual(saved.input, incoming.input)
  const sameResult = sameTool && saved.output?.digest === incoming.output?.digest
  if (incoming.mcpApp) {
    const existing = saved.mcpApp
    if (
      !sameTool ||
      (existing &&
        (item.retainedRevision === undefined || isDeepStrictEqual(existing, incoming.mcpApp)))
    ) {
      return skip
    }
    if (sameResult || item.retainedRevision === undefined || incoming.output) {
      return sameResult ? write : skip
    }
    const body = view.item(id)?.body
    return body?.kind === 'tool-call' && body.output
      ? { kind: 'resolved', item: { ...item, body: { ...incoming, output: body.output } } }
      : skip
  }
  const timed = saved.durationMs == null && incoming.durationMs != null
  const command = isCommand(saved)
  const addTime = sameTool && !saved.mcpApp && !command && timed
  if (!sameCall || (!saved.output && !saved.mcpApp) || saved.state === 'running' || saved.endedAs) {
    return snapshot()
  }
  const matches = command && (!owner || matchesOldCall(saved, incoming))
  const reportsStatus =
    saved.exitCode == null &&
    (incoming.exitCode != null ||
      (incoming.state === 'failed' && (saved.state !== 'failed' || timed)))
  // Old histories lack the preview flag. Inspect only candidates whose stored marker admits a cut.
  let legacy: AgentJournalToolCallItem | undefined
  if (
    (!saved.codexHelperTurnId || saved.codexHelperPreview) &&
    saved.output?.truncated &&
    matches &&
    (reportsStatus || incoming.output) &&
    view.storedOutputTruncated?.(row) !== false
  ) {
    const prior = view.item(id)?.body
    if (prior?.kind === 'tool-call' && prior.output?.truncated && !isCapCut(prior.output)) {
      legacy = prior
    }
  }
  const preview = saved.codexHelperPreview || legacy
  const provisional = preview || saved.codexHelperSnapshot
  const merge = (body: AgentJournalToolCallItem): JournalTimelineItemResult => {
    const bytes = estimateStructuredAgentSessionItemBytes(item.identity, body)
    return bytes <= reservedBytes
      ? { ...write, item: { ...item, body } }
      : { kind: 'dropped', retainedOutput: { revision: row.revision, bytes } }
  }
  const finalizes =
    reportsStatus && (provisional || saved.state === 'completed' || incoming.state === 'failed')
  const { output: before } = saved
  const { output: after } = incoming
  const shorter = lessOutput(legacy?.output ?? before, after)
  if ((!after && addTime) || (matches && finalizes && shorter)) {
    const prior = legacy ?? view.item(id)?.body
    if (prior?.kind !== 'tool-call') {
      return skip
    }
    if (after && prior.output && !matchesSavedPrefix(prior.output, after.head)) {
      return provisional ? snapshot() : skip
    }
    return merge({
      ...prior,
      codexHelperTurnId: turnId,
      ...(preview ? { codexHelperPreview: true as const } : {}),
      state: incoming.state,
      ...(incoming.exitCode != null ? { exitCode: incoming.exitCode } : {}),
      ...(timed ? { durationMs: incoming.durationMs } : {})
    })
  }
  if (saved.codexHelperSnapshot && reportsStatus && after && matches) {
    return snapshot()
  }
  const extended =
    before &&
    after &&
    !after.truncated &&
    before.byteLength < after.byteLength &&
    digestPayload(utf8Head(after.head, before.byteLength)) === before.digest
  // Save newly supplied text in this write, even if the sink closes before the acknowledgement.
  const replaceApp = saved.mcpApp && (!before || (changed && sameResult))
  if (sameTool && after && ((extended && incoming.mcpIdentity) || replaceApp)) {
    const app = extended || changed ? undefined : saved.mcpApp
    const body = { ...incoming, mcpApp: app }
    if (estimateStructuredAgentSessionItemBytes(item.identity, body) > reservedBytes) {
      return write
    }
    return {
      kind: 'resolved',
      item: { ...item, body },
      retainedOutput: { revision: row.revision + 1, app, bytes: 0, refresh: !app }
    }
  }
  if (
    (matches || (sameTool && !saved.mcpApp)) &&
    (saved.state === incoming.state || finalizes) &&
    compatible &&
    before &&
    after &&
    !after.truncated
  ) {
    const enriches = before.digest === after.digest && (finalizes || timed)
    if (enriches || (preview && !shorter) || extended) {
      return merge({
        ...incoming,
        ...(saved.codexHelperSnapshot ? { codexHelperSnapshot: true as const } : {}),
        ...(enriches && (saved.name !== 'shell' || incoming.name === 'shell')
          ? { name: saved.name, input: saved.input }
          : {}),
        ...(saved.exitCode != null ? { exitCode: saved.exitCode } : {}),
        ...(saved.durationMs != null ? { durationMs: saved.durationMs } : {})
      })
    }
  }
  // A turn end can mark a streaming command failed before Codex sends its final output.
  if (
    saved.state === 'failed' &&
    saved.exitCode === undefined &&
    saved.codexHelperTurnId === undefined &&
    (incoming.exitCode !== undefined ||
      (after && (!shorter || incoming.state !== 'failed') && command))
  ) {
    return write
  }
  const result: CodexHelperToolDrop = { kind: 'dropped' }
  if (key && !owner && turnId) {
    result.settlementId = `${key}:${turnId}`
  }
  // A structured MCP result can supply its app without repeating the saved text.
  if (item.capture && sameTool && (sameResult || !after || !before)) {
    result.reason = 'item-settled'
    const keepOutput = !after && before
    if (keepOutput || saved.mcpApp) {
      result.retainedOutput = {
        revision: row.revision,
        bytes: keepOutput
          ? Buffer.byteLength(JSON.stringify({ output: before })) +
            (view.storedTextJsonBytes?.(row) ?? 0)
          : 0,
        ...(changed && saved.mcpApp ? { refresh: true } : { app: saved.mcpApp })
      }
    }
  }
  return result
}

type Output = AgentJournalToolCallItem['output']
function lessOutput(a: Output, b: Output) {
  if (!a || !b || a.byteLength <= b.byteLength) {
    return !b
  }
  if (!a.truncated || !a.head || isCapCut(a)) {
    return true
  }
  return b.head.length <= a.head.length || !b.head.startsWith(a.head)
}

export function codexHistoryBody(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null,
  turnId?: string,
  order?: ReadonlyMap<string, number>
) {
  const previous = saved?.body
  const owner = previous?.kind === 'tool-call' && previous.codexHelperTurnId
  if (owner && turnId && owner !== turnId) {
    const rank = order?.get(owner) ?? (previous.output ? Infinity : -1)
    if (rank >= (order?.get(turnId) ?? 0)) {
      return previous
    }
  }
  let result = withSavedCutOutput(body, saved)
  if (result.kind !== 'tool-call' || result.state === 'running' || !turnId) {
    return result
  }
  if (
    previous?.kind === 'tool-call' &&
    previous.state !== 'running' &&
    previous.output &&
    (previous.codexHelperSnapshot || previous.codexHelperPreview
      ? (previous.exitCode === result.exitCode && previous.state === result.state) ||
        (result.output && matchesSavedPrefix(previous.output, result.output.head))
      : isCapCut(previous.output)) &&
    previous.output.digest !== result.output?.digest &&
    lessOutput(previous.output, result.output) &&
    previous.codexHelperTurnId === turnId
  ) {
    result = { ...result, output: previous.output }
    if (previous.codexHelperPreview) {
      result.codexHelperPreview = true
    }
  }
  const tagged = { ...result, codexHelperTurnId: turnId }
  if (previous?.kind === 'tool-call' && previous.codexHelperSnapshot) {
    return isDeepStrictEqual(previous, { ...tagged, codexHelperSnapshot: true }) ? previous : tagged
  }
  return isDeepStrictEqual(previous, result) ? result : tagged
}
