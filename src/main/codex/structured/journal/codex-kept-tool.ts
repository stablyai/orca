import { guardSnapshot, retained, snapshotBody } from './codex-kept-replay'
import { isDeepStrictEqual } from 'node:util'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import type {
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { keepAgentJournalToolTiming } from '../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import type { JournalTimelineView } from '../../../native-chat/agent-session-journal/writing/journal-timeline-view'
import type * as timeline from '../../../native-chat/agent-session-journal/writing/journal-timeline-resolution'
import { codexToolTurnKey } from '../../../native-chat/agent-session-journal/provider-history/journal-codex-tool-turn'
import type { JournalRetainedOutput } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import {
  compareKeptCall,
  compareKeptResult,
  extendsSavedOutput,
  isCommand,
  matchesOldCall,
  supersedesStreamingFailure,
  type KeptCallComparison,
  type KeptResultComparison
} from './codex-kept-tool-comparison'
import * as cut from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'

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

/** One saved tool row and the incoming record that may replace it. */
export type KeptToolWrite = {
  view: JournalTimelineView
  item: CodexHelperToolWrite
  incoming: AgentJournalToolCallItem
  itemId: string
  row: AgentJournalRenderItem
  saved: AgentJournalToolCallItem
  reservedBytes: number
}

// The latest snapshot can be older than a completion already queued by the reconnect.
export function resolveCodexHelperTool(
  view: JournalTimelineView,
  item: CodexHelperToolWrite,
  reservedBytes: number
): timeline.JournalTimelineItemResult {
  let incoming = item.body
  const itemId = agentJournalItemKey(item.identity)
  const row = view.item(itemId, 'stored')
  const saved = row?.body
  const expected = item.retainedRevision
  if (incoming.kind !== 'tool-call' || (expected !== undefined && row?.revision !== expected)) {
    return { kind: 'dropped' }
  }
  if (item.guarded === 'running' && !(saved?.kind === 'tool-call' && saved.state === 'running')) {
    return { kind: 'dropped' }
  }
  if (!row || saved?.kind !== 'tool-call') {
    return incoming.mcpApp || item.guarded === 'capture'
      ? { kind: 'dropped' }
      : writeSnapshot(item, incoming, reservedBytes)
  }
  if (
    item.guarded &&
    incoming.name === 'shell' &&
    isCommand(saved) &&
    matchesOldCall(saved, incoming)
  ) {
    incoming = { ...incoming, name: saved.name, input: saved.input }
  }
  const write: KeptToolWrite = { view, item, incoming, itemId, row, saved, reservedBytes }
  // Bind an untagged result once, without rewriting its blob. A new revision invalidates the binding.
  const turnKey = saved.codexHelperTurnId ? undefined : codexToolTurnKey(row)
  const owner = turnKey ? view.settlementValue?.(turnKey) : saved.codexHelperTurnId
  const call = compareKeptCall(saved, incoming, owner, item)
  if (item.guarded) {
    const guarded = guardSnapshot(write, call)
    if (guarded) {
      return guarded.kind === 'dropped' ? guarded : mergeWithinReservation(write, guarded)
    }
  }
  if (incoming.mcpApp) {
    return attachApp(write, call, incoming.mcpApp)
  }
  if (
    !call.sameCall ||
    (!saved.output && !saved.mcpApp) ||
    saved.state === 'running' ||
    saved.endedAs
  ) {
    return writeSnapshot(item, incoming, reservedBytes)
  }
  const result = compareKeptResult(saved, incoming, call, () => readLegacyPreview(write))
  const settled = settleKeptOutput(write, call, result)
  if (settled) {
    return settled
  }
  const extended = extendsSavedOutput(saved.output, incoming.output)
  const updated =
    replaceApp(write, call, result, extended) ?? replaceOutput(write, call, result, extended)
  if (updated) {
    return updated
  }
  if (result.sameCommand && result.finalizes && (owner || result.provisional)) {
    return writeSnapshot(item, incoming, reservedBytes)
  }
  if (supersedesStreamingFailure(saved, incoming, result.shorter)) {
    return { kind: 'resolved', item }
  }
  return dropKeptTool(write, call, result, turnKey)
}

function writeSnapshot(
  item: CodexHelperToolWrite,
  incoming: AgentJournalToolCallItem,
  reservedBytes: number
): timeline.JournalTimelineItemResult {
  return mergeWithinReservation({ item, reservedBytes }, snapshotBody(item, incoming))
}

function readSavedCall({ view, itemId }: KeptToolWrite): AgentJournalToolCallItem | undefined {
  const body = view.item(itemId)?.body
  return body?.kind === 'tool-call' ? body : undefined
}

/** Old histories lack the preview flag. Inspect only candidates whose stored marker admits a cut. */
function readLegacyPreview(write: KeptToolWrite): AgentJournalToolCallItem | undefined {
  const { view, row, saved } = write
  if (
    (saved.codexHelperTurnId && !saved.codexHelperPreview) ||
    !saved.output?.truncated ||
    view.storedOutputTruncated?.(row) === false
  ) {
    return undefined
  }
  const prior = readSavedCall(write)
  return prior?.output?.truncated && !cut.isCapCut(prior.output) ? prior : undefined
}

function attachApp(
  write: KeptToolWrite,
  { sameTool, sameResult }: KeptCallComparison,
  app: NonNullable<AgentJournalToolCallItem['mcpApp']>
): timeline.JournalTimelineItemResult {
  const { item, incoming, saved } = write
  const old = saved.mcpApp
  const moved =
    old &&
    (old.server !== app.server || old.tool !== app.tool || old.resourceUri !== app.resourceUri)
  if (!sameTool || moved || isDeepStrictEqual(old, app)) {
    return { kind: 'dropped' }
  }
  const body = saved.codexHelperSnapshot
    ? { ...incoming, codexHelperSnapshot: true as const }
    : incoming
  const timed = keepAgentJournalToolTiming(body, saved)
  if (sameResult) {
    return { kind: 'resolved', item: { ...item, body: timed } }
  }
  const output = item.retainedRevision === undefined ? undefined : readSavedCall(write)?.output
  return output
    ? { kind: 'resolved', item: { ...item, body: { ...timed, output } } }
    : { kind: 'dropped' }
}

function mergeWithinReservation(
  {
    item,
    row,
    saved,
    reservedBytes
  }: Pick<KeptToolWrite, 'item' | 'reservedBytes'> & {
    row?: AgentJournalRenderItem
    saved?: AgentJournalToolCallItem
  },
  body: AgentJournalToolCallItem,
  refresh = false
): timeline.JournalTimelineItemResult {
  const timed = keepAgentJournalToolTiming(body, saved)
  const bytes = estimateStructuredAgentSessionItemBytes(item.identity, timed)
  const revision = row?.revision ?? 0
  if (bytes > reservedBytes) {
    return { kind: 'dropped', retainedOutput: { revision, bytes } }
  }
  const retainedOutput = refresh ? { revision: revision + 1, bytes, refresh } : undefined
  return { kind: 'resolved', item: { ...item, body: timed }, retainedOutput }
}

/** Adds the incoming status, name or duration to the saved output. */
function settleKeptOutput(
  write: KeptToolWrite,
  { compatible }: KeptCallComparison,
  result: KeptResultComparison
): timeline.JournalTimelineItemResult | undefined {
  const { item, incoming } = write
  const { addsDuration, classifies, preview } = result
  const after = incoming.output
  const addsMetadata = result.accepted && compatible && !after && (addsDuration || classifies)
  if (!addsMetadata && !(result.sameCommand && result.finalizes && result.shorter)) {
    return undefined
  }
  const prior = result.legacyPreview ?? readSavedCall(write)
  if (!prior) {
    return { kind: 'dropped' }
  }
  if (preview && after && prior.output && !cut.matchesSavedPrefix(prior.output, after.head)) {
    return writeSnapshot(item, incoming, write.reservedBytes)
  }
  return mergeWithinReservation(write, {
    ...prior,
    ...(classifies ? { name: incoming.name, input: incoming.input } : {}),
    codexHelperTurnId: incoming.codexHelperTurnId,
    ...(preview ? { codexHelperPreview: true as const } : {}),
    state: incoming.state,
    ...(incoming.exitCode != null ? { exitCode: incoming.exitCode } : {}),
    ...(addsDuration ? { durationMs: incoming.durationMs } : {})
  })
}

/** Saves newly supplied text in this write, even if the sink closes before the acknowledgement. */
function replaceApp(
  { item, incoming, row, saved }: KeptToolWrite,
  { sameTool, reloadsApp }: KeptCallComparison,
  { shorter }: KeptResultComparison,
  extended: boolean
): timeline.JournalTimelineItemResult | undefined {
  const { output: before, mcpApp: old } = saved
  const firstOutput = old && !before && incoming.output
  const replaces =
    (extended && incoming.mcpIdentity) || firstOutput || (reloadsApp && (!before || !shorter))
  if (!sameTool || !replaces) {
    return undefined
  }
  const keep = old?.hasAppData && !item.appData && item.capture === old.resourceUri
  return {
    kind: 'resolved',
    item: {
      ...item,
      body: keepAgentJournalToolTiming(keep ? { ...incoming, mcpApp: old } : incoming, saved)
    },
    retainedOutput: { revision: row.revision + 1, app: old, bytes: 0, refresh: !keep }
  }
}

/** Takes the incoming output when it repeats, continues or completes the saved one. */
function replaceOutput(
  write: KeptToolWrite,
  { compatible }: KeptCallComparison,
  { accepted, finalizes, addsDuration, classifies, preview, shorter }: KeptResultComparison,
  extended: boolean
): timeline.JournalTimelineItemResult | undefined {
  const { incoming, saved } = write
  const { output: before } = saved
  const { output: after } = incoming
  if (!accepted || !compatible || !before || !after || after.truncated) {
    return undefined
  }
  const enriches = before.digest === after.digest && (finalizes || addsDuration || classifies)
  if (!enriches && !(preview && !shorter) && !extended) {
    return undefined
  }
  return mergeWithinReservation(write, {
    ...incoming,
    ...(saved.codexHelperSnapshot ? { codexHelperSnapshot: true as const } : {}),
    ...(enriches && !classifies ? { name: saved.name, input: saved.input } : {}),
    ...(saved.exitCode != null ? { exitCode: saved.exitCode } : {}),
    ...(saved.durationMs != null ? { durationMs: saved.durationMs } : {})
  })
}

/** Keeps the saved row, and reports what it retains for an app the record can still supply. */
function dropKeptTool(
  write: KeptToolWrite,
  { owner, sameTool, sameResult, revokesApp, reloadsApp }: KeptCallComparison,
  { shorter }: KeptResultComparison,
  turnKey: string | undefined
): timeline.JournalTimelineItemResult {
  const { item, incoming, saved } = write
  const { output: before } = saved
  const { output: after, codexHelperTurnId: turnId } = incoming
  const dropped: CodexHelperToolDrop = {
    kind: 'dropped',
    ...(turnKey && !owner && turnId ? { settlementId: `${turnKey}:${turnId}` } : {})
  }
  // A structured MCP result can supply its app without repeating the saved text.
  if (!item.capture || !sameTool || !(sameResult || shorter || !before)) {
    return dropped
  }
  const keepsOutput = shorter && before
  const mustMatchSaved = after && !reloadsApp && !saved.codexHelperSnapshot
  if (keepsOutput && (revokesApp || mustMatchSaved)) {
    const prior = readSavedCall(write)
    if (!prior?.output) {
      return dropped
    }
    if (revokesApp) {
      const body = { ...prior, mcpApp: undefined, codexHelperSnapshot: true as const }
      return mergeWithinReservation(write, body, true)
    }
    if (after && (after.truncated || !cut.matchesSavedPrefix(prior.output, after.head))) {
      return dropped
    }
  }
  return {
    ...dropped,
    reason: 'item-settled',
    retainedOutput: retained(write, !!keepsOutput)
  }
}
