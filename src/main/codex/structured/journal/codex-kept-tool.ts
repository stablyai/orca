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
import { codexToolTurnKey } from '../../../native-chat/agent-session-journal/journal-codex-tool-turn'
import type { JournalRetainedOutput } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import * as cut from '../../../native-chat/agent-session-journal/journal-tool-output-cap'

export type CodexHelperToolWrite = timeline.JournalResolvedItem & {
  kind: 'codex-kept-tool'
  capture?: boolean | string
  guarded?: 'capture' | 'recover' | 'running'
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
  const { body: raw, retainedRevision: expected } = item
  const id = agentJournalItemKey(item.identity)
  const row = view.item(id, 'stored')
  const saved = row?.body
  const write = { kind: 'resolved', item } as const
  const skip = { kind: 'dropped' } as const
  if (raw.kind !== 'tool-call' || (expected !== undefined && row?.revision !== expected)) {
    return skip
  }
  const merge = (body: AgentJournalToolCallItem, refresh = false) => {
    const bytes = estimateStructuredAgentSessionItemBytes(item.identity, body)
    const revision = row?.revision ?? 0
    if (bytes > reservedBytes) {
      return { ...skip, retainedOutput: { revision, bytes } }
    }
    const retainedOutput = refresh ? { revision: revision + 1, bytes, refresh } : undefined
    return { ...write, item: { ...item, body }, retainedOutput }
  }
  let incoming = raw
  const snapshot = () =>
    isCommand(incoming) || item.guarded === 'recover'
      ? merge({ ...incoming, codexHelperSnapshot: true })
      : write
  if (item.guarded === 'running' && !(saved?.kind === 'tool-call' && saved.state === 'running')) {
    return skip
  }
  if (!row || saved?.kind !== 'tool-call') {
    return incoming.mcpApp || item.guarded === 'capture' ? skip : snapshot()
  }
  // Bind an untagged result once, without rewriting its blob. A new revision invalidates the binding.
  const key = saved.codexHelperTurnId ? undefined : codexToolTurnKey(row)
  const owner = key ? view.settlementValue?.(key) : saved.codexHelperTurnId
  const { output: before, mcpApp: old } = saved
  const changed = typeof item.capture === 'string' && old?.resourceUri !== item.capture
  const command = isCommand(saved)
  const matching = command && matchesOldCall(saved, incoming)
  if (item.guarded && matching && incoming.name === 'shell') {
    incoming = { ...incoming, name: saved.name, input: saved.input }
  }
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
  // An app attachment must keep a partial result eligible for the next full import.
  const marker = saved.codexHelperSnapshot ? { codexHelperSnapshot: true as const } : {}
  const retained = (keepText: boolean): JournalRetainedOutput => ({
    revision: row.revision,
    bytes:
      keepText && before
        ? Buffer.byteLength(JSON.stringify({ output: before })) +
          (view.storedTextJsonBytes?.(row) ?? 0)
        : 0,
    app: old,
    refresh: (!!item.guarded && !!old && changed) || (item.appData && !old?.hasAppData)
  })
  // A known invocation can use the normal completion rules, including filling absent text.
  const recover = item.guarded !== 'capture' && (!owner || owner === turnId)
  const equivalent = sameTool || (matching && saved.state !== 'running')
  if (item.guarded && !(recover && owner && equivalent && compatible)) {
    if (recover && saved.state === 'running' && matchesOldCall(saved, incoming)) {
      const prior = before && cut.lessOutput(before, after) ? view.item(id)?.body : null
      const output = prior?.kind === 'tool-call' ? prior.output : undefined
      if (!output || (after && !cut.matchesSavedPrefix(output, after.head))) {
        return snapshot()
      }
      return merge({
        ...incoming,
        output,
        codexHelperSnapshot: true,
        codexHelperPreview: true
      })
    }
    if (!sameTool || !((sameResult && before) || (owner === turnId && !after))) {
      return skip
    }
    return { ...skip, reason: 'item-settled', retainedOutput: retained(!after) }
  }
  if (app) {
    const changedUri = expected === undefined && old?.resourceUri !== app.resourceUri
    const moved = old && (old.server !== app.server || old.tool !== app.tool || changedUri)
    if (!sameTool || moved || isDeepStrictEqual(old, app)) {
      return skip
    }
    if (sameResult || expected === undefined) {
      return sameResult ? { ...write, item: { ...item, body: { ...incoming, ...marker } } } : skip
    }
    const body = view.item(id)?.body
    return body?.kind === 'tool-call' && body.output
      ? { ...write, item: { ...item, body: { ...incoming, ...marker, output: body.output } } }
      : skip
  }
  const timed = saved.durationMs == null && incoming.durationMs != null
  if (!sameCall || (!before && !old) || saved.state === 'running' || saved.endedAs) {
    return snapshot()
  }
  const matches = command && (!owner || matching)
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
    result.retainedOutput = retained(!!keepOutput)
  }
  return result
}

export function codexHistoryBody(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null,
  turnId: string | undefined,
  adopt: Map<string, string>
) {
  const previous = saved?.body
  const owner = previous?.kind === 'tool-call' && previous.codexHelperTurnId
  let result = cut.withSavedCutOutput(body, saved)
  if (result.kind !== 'tool-call' || result.state === 'running' || !turnId) {
    return result
  }
  if (
    previous?.kind === 'tool-call' &&
    previous.state !== 'running' &&
    previous.output &&
    (previous.codexHelperPreview
      ? result.output
        ? cut.matchesSavedPrefix(previous.output, result.output.head)
        : previous.exitCode === result.exitCode && previous.state === result.state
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
