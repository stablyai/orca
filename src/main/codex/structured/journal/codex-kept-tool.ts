import { isDeepStrictEqual } from 'node:util'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalTimelineView } from '../../../native-chat/agent-session-journal/writing/journal-timeline-view'
import type * as timeline from '../../../native-chat/agent-session-journal/writing/journal-timeline-resolution'
import { readRecord } from '../../app-server/codex-item-field-readers'
import * as payload from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { codexToolTurnKey } from '../../../native-chat/agent-session-journal/provider-history/journal-codex-tool-turn'
import type { JournalRetainedOutput } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import * as cut from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'

export type CodexHelperToolWrite = timeline.JournalResolvedItem & {
  kind: 'codex-kept-tool'
  capture?: boolean | string
  hasArguments?: boolean
  appData?: boolean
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
  const same = saved.name === incoming.name
  const shell = incoming.name === 'shell' || (saved.name === 'shell' && isCommand(incoming))
  if (isCommand(saved) && 'command' in next && (same || shell)) {
    const { command, cwd } = next
    const sameDirectory = cwd == null || prior.cwd == null || cwd === prior.cwd
    return (command == null || command === prior.command) && sameDirectory
  }
  return same && (incoming.input == null || isDeepStrictEqual(saved.input, incoming.input))
}

// The latest snapshot can be older than a completion already queued by the reconnect.
export function resolveCodexHelperTool(
  view: JournalTimelineView,
  item: CodexHelperToolWrite,
  reservedBytes: number
): timeline.JournalTimelineItemResult {
  const incoming = item.body
  const id = agentJournalItemKey(item.identity)
  const row = view.item(id, 'stored')
  const saved = row?.body
  const write = { kind: 'resolved', item } as const
  const skip = { kind: 'dropped' } as const
  const expected = item.retainedRevision
  if (incoming.kind !== 'tool-call' || (expected !== undefined && row?.revision !== expected)) {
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
  const { output: before, mcpApp: old } = saved
  const changed = typeof item.capture === 'string' && old?.resourceUri !== item.capture
  const command = isCommand(saved)
  const sparse = incoming.exitCode == null && incoming.state === 'completed'
  const revoked = changed && old
  const compatible =
    !(item.hasArguments && incoming.input == null && saved.input != null) &&
    !revoked &&
    (saved.state === incoming.state || (command && (saved.exitCode == null || sparse))) &&
    (saved.exitCode == null || incoming.exitCode == null || saved.exitCode === incoming.exitCode)
  const { codexHelperTurnId: turnId, output: after, mcpApp: app } = incoming
  const sameCall = owner ? owner === turnId : compatible && matchesOldCall(saved, incoming)
  const sameName = sameCall && saved.state === incoming.state && saved.name === incoming.name
  const sameTool = sameName && isDeepStrictEqual(saved.input, incoming.input)
  const sameResult = sameTool && before?.digest === after?.digest
  if (app) {
    const moved =
      old &&
      (old.server !== app.server || old.tool !== app.tool || old.resourceUri !== app.resourceUri)
    if (!sameTool || moved || isDeepStrictEqual(old, app)) {
      return skip
    }
    if (sameResult || expected === undefined) {
      return sameResult ? write : skip
    }
    const body = view.item(id)?.body
    return body?.kind === 'tool-call' && body.output
      ? { kind: 'resolved', item: { ...item, body: { ...incoming, output: body.output } } }
      : skip
  }
  const timed = saved.durationMs == null && incoming.durationMs != null
  if (!sameCall || (!before && !old) || saved.state === 'running' || saved.endedAs) {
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
    before?.truncated &&
    matches &&
    (reportsStatus || after) &&
    view.storedOutputTruncated?.(row) !== false
  ) {
    const prior = view.item(id)?.body
    if (prior?.kind === 'tool-call' && prior.output?.truncated && !cut.isCapCut(prior.output)) {
      legacy = prior
    }
  }
  const preview = saved.codexHelperPreview || legacy
  const provisional = preview || saved.codexHelperSnapshot
  const merge = (body: AgentJournalToolCallItem, refresh = false) => {
    const bytes = estimateStructuredAgentSessionItemBytes(item.identity, body)
    const revision = row.revision
    if (bytes > reservedBytes) {
      return { ...skip, retainedOutput: { revision, bytes } }
    }
    const retainedOutput = refresh ? { revision: revision + 1, bytes, refresh } : undefined
    return { ...write, item: { ...item, body }, retainedOutput }
  }
  const finalizes =
    reportsStatus && (provisional || saved.state === 'completed' || incoming.state === 'failed')
  const shorter = cut.lessOutput(legacy?.output ?? before, after)
  const accepted = (matches || (sameTool && !old)) && (saved.state === incoming.state || finalizes)
  const classified = saved.name === 'shell' && incoming.name !== 'shell'
  const metadata = accepted && compatible && !after && (timed || classified)
  if (metadata || (matches && finalizes && shorter)) {
    const prior = legacy ?? view.item(id)?.body
    if (prior?.kind !== 'tool-call') {
      return skip
    }
    if (preview && after && prior.output && !cut.matchesSavedPrefix(prior.output, after.head)) {
      return snapshot()
    }
    return merge({
      ...prior,
      ...(classified ? { name: incoming.name, input: incoming.input } : {}),
      codexHelperTurnId: turnId,
      ...(preview ? { codexHelperPreview: true as const } : {}),
      state: incoming.state,
      ...(incoming.exitCode != null ? { exitCode: incoming.exitCode } : {}),
      ...(timed ? { durationMs: incoming.durationMs } : {})
    })
  }
  const extended =
    before &&
    after &&
    !after.truncated &&
    before.byteLength < after.byteLength &&
    payload.digestPayload(payload.utf8Head(after.head, before.byteLength)) === before.digest
  // Save newly supplied text in this write, even if the sink closes before the acknowledgement.
  const reload = revoked || (owner && changed && !sameResult)
  const replaceApp = (old && !before && after) || (reload && (!before || !shorter))
  if (sameTool && ((extended && incoming.mcpIdentity) || replaceApp)) {
    const keep = old?.hasAppData && !item.appData && item.capture === old.resourceUri
    const body = keep ? { ...incoming, mcpApp: old } : incoming
    const retainedOutput = { revision: row.revision + 1, app: old, bytes: 0, refresh: !keep }
    return { ...write, item: { ...item, body }, retainedOutput }
  }
  if (accepted && compatible && before && after && !after.truncated) {
    const enriches = before.digest === after.digest && (finalizes || timed || classified)
    if (enriches || (preview && !shorter) || extended) {
      return merge({
        ...incoming,
        ...(saved.codexHelperSnapshot ? { codexHelperSnapshot: true as const } : {}),
        ...(enriches && !classified ? { name: saved.name, input: saved.input } : {}),
        ...(saved.exitCode != null ? { exitCode: saved.exitCode } : {}),
        ...(saved.durationMs != null ? { durationMs: saved.durationMs } : {})
      })
    }
  }
  if (matches && finalizes && (owner || provisional)) {
    return snapshot()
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
  if (item.capture && sameTool && (sameResult || shorter || !before)) {
    const keepOutput = shorter && before
    if (keepOutput && (revoked || (after && !reload && !saved.codexHelperSnapshot))) {
      const prior = view.item(id)?.body
      if (
        prior?.kind !== 'tool-call' ||
        !prior.output ||
        (after &&
          !revoked &&
          (after.truncated || !cut.matchesSavedPrefix(prior.output, after.head)))
      ) {
        return result
      }
      if (revoked) {
        return merge({ ...prior, mcpApp: undefined, codexHelperSnapshot: true }, true)
      }
    }
    result.reason = 'item-settled'
    result.retainedOutput = {
      revision: row.revision,
      bytes: keepOutput
        ? Buffer.byteLength(JSON.stringify({ output: before })) +
          (view.storedTextJsonBytes?.(row) ?? 0)
        : 0,
      app: old,
      refresh: item.appData && !old?.hasAppData
    }
  }
  return result
}

export function codexHistoryBody(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null,
  turnId: string | undefined,
  order: ReadonlyMap<string, number> | undefined,
  adopt: Map<string, string>
) {
  const previous = saved?.body
  const owner = previous?.kind === 'tool-call' && previous.codexHelperTurnId
  if (owner && turnId && owner !== turnId) {
    const rank = order?.get(owner) ?? (previous.output ? Infinity : -1)
    if (rank >= (order?.get(turnId) ?? 0)) {
      return previous
    }
  }
  let result = cut.withSavedCutOutput(body, saved)
  if (result.kind !== 'tool-call' || result.state === 'running' || !turnId) {
    return result
  }
  if (
    previous?.kind === 'tool-call' &&
    previous.state !== 'running' &&
    previous.output &&
    (previous.codexHelperPreview
      ? (previous.exitCode === result.exitCode && previous.state === result.state) ||
        (result.output && cut.matchesSavedPrefix(previous.output, result.output.head))
      : previous.codexHelperSnapshot || cut.isCapCut(previous.output)) &&
    previous.output.digest !== result.output?.digest &&
    cut.lessOutput(previous.output, result.output) &&
    previous.codexHelperTurnId === turnId
  ) {
    result = { ...result, output: previous.output }
    if (previous.codexHelperPreview) {
      result.codexHelperPreview = true
    }
  }
  if (saved && !owner && isDeepStrictEqual(previous, result)) {
    if (saved.itemId.includes('codex-item')) {
      adopt.set(codexToolTurnKey(saved), turnId)
    }
    return result
  }
  const tagged = { ...result, codexHelperTurnId: turnId }
  if (previous?.kind === 'tool-call' && previous.codexHelperSnapshot) {
    return isDeepStrictEqual(previous, { ...tagged, codexHelperSnapshot: true }) ? previous : tagged
  }
  return tagged
}
