import { readCodexCappedOutputMeta } from '../../structured/items/codex-item-result-readers'
import {
  utf8Head,
  JOURNAL_RUNNING_PREVIEW_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { isCapCut } from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import { journalLifecycleItemMutation } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { historicalTurnLifecycle } from '../../structured/journal/codex-structured-journal-translation-restore'
import { agentJournalTurnBody } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { interruptedAgentJournalToolCall } from '../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import { codexJournalItem } from '../../structured/items/codex-structured-item-translation'
import type { CodexHelperName } from '../../structured/items/codex-collab-agent-item-translation'
import type {
  AgentJournalItemBody,
  AgentJournalRowAttribution,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { codexItemRunState } from '../../structured/items/codex-item-run-state'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { STATUS_TRACKED_TOOL_TYPES } from './codex-history-source-facts'
import { generatedImageBlocks } from '../../../../shared/native-chat/transcript/images/native-chat-generated-image'
import { savedAgentSessionCompactionRow } from '../../../../shared/agent-session/conversation-context/agent-session-compaction'

export function preserveSavedHistoryPayload(
  item: CodexThreadItem,
  translated: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null
): AgentJournalItemBody {
  const old = saved?.body
  if (item.type === 'fileChange' && item.changes === undefined) {
    const fields = readRecord(old?.kind === 'tool-call' ? old.input : null)
    const patch =
      old?.kind === 'diff'
        ? old
        : old?.kind === 'tool-call' &&
            old.name === 'Diff' &&
            typeof fields.path === 'string' &&
            Object.keys(fields).length === 1 &&
            old.output
          ? { path: fields.path, patch: old.output }
          : null
    if (patch && old) {
      // Retained bytes never override authoritative application status.
      const state = codexItemRunState(item)
      translated =
        item.status == null
          ? old
          : state === 'completed'
            ? old.kind === 'diff'
              ? old
              : { kind: 'diff', path: patch.path, patch: patch.patch }
            : {
                kind: 'tool-call',
                name: 'Diff',
                callId: old?.kind === 'tool-call' ? old.callId : item.id,
                input: { path: patch.path },
                output: patch.patch,
                state
              }
    }
  }
  if (
    old?.kind === 'message' &&
    item.type === 'imageGeneration' &&
    item.status == null &&
    item.savedPath == null &&
    item.result == null &&
    item.failure == null
  ) {
    translated = { ...old, blocks: generatedImageBlocks(old.blocks) }
  }
  if (
    old?.kind === 'tool-call' &&
    translated.kind === 'tool-call' &&
    STATUS_TRACKED_TOOL_TYPES.includes(item.type)
  ) {
    if (item.status == null) {
      translated.state = old.state
    }
    if (old.endedAs === 'interrupted') {
      translated = interruptedAgentJournalToolCall(translated)
    }
    if (translated.output === undefined && old.output !== undefined) {
      if (
        saved?.agentId &&
        item.type === 'commandExecution' &&
        translated.state !== 'running' &&
        (old.state === 'running' ||
          old.codexHelperPreview ||
          (old.output.truncated && !isCapCut(old.output)))
      ) {
        translated.codexHelperPreview = true
      }
      if (old.codexHelperSnapshot) {
        translated.codexHelperSnapshot = true
      }
      translated.output = old.output
    }
  }
  // The app is the host's own capture; Codex's history never names it.
  if (old?.kind === 'tool-call' && old.mcpApp && translated.kind === 'tool-call') {
    translated = { ...translated, mcpApp: old.mcpApp }
  }
  return translated
}

export function projectCodexHistoryItem(
  item: CodexThreadItem,
  saved: AgentJournalRenderItem | null = null,
  interrupted = false,
  helperName?: CodexHelperName,
  turnId?: string,
  unfinishedImport = false
): AgentJournalItemBody | null {
  if (item.type === 'subAgentActivity') {
    return null
  }
  let body =
    item.type === 'contextCompaction'
      ? savedAgentSessionCompactionRow(saved?.body)
      : codexJournalItem(item, helperName).body
  if (!body) {
    return null
  }
  const prior = saved?.body
  const reused =
    (item.type === 'commandExecution' || item.type === 'mcpToolCall') &&
    prior?.kind === 'tool-call' &&
    turnId &&
    prior.codexHelperTurnId &&
    prior.codexHelperTurnId !== turnId
  if (!reused) {
    body = preserveSavedHistoryPayload(item, body, saved)
  }
  if (
    body.kind === 'message' &&
    item.type === 'agentMessage' &&
    (prior ? prior.kind === 'message' && prior.recoveredTurnReply : unfinishedImport)
  ) {
    body.recoveredTurnReply = true
  }
  if (body.kind === 'tool-call' && (interrupted || body.endedAs === 'interrupted')) {
    body = interruptedAgentJournalToolCall(body)
    if (item.type === 'commandExecution') {
      delete body.exitCode
      delete body.durationMs
    }
  }
  if (body.kind === 'tool-call' && body.output && body.output.truncated) {
    // A later observation can complete a tool without repeating its output.
    if (item.type !== 'dynamicToolCall' && body.state === 'running' && isCapCut(body.output)) {
      const head = utf8Head(body.output.head, JOURNAL_RUNNING_PREVIEW_LIMITS.inlineHeadBytes)
      return { ...body, output: { ...body.output, head } }
    }
    const old = saved?.body?.kind === 'tool-call' ? saved.body : null
    if (old?.output?.digest === body.output.digest && old.output.head === body.output.head) {
      if (old.incompletePrEvidence) {
        body.incompletePrEvidence = true
      }
      if (old.verifiedPushEdges) {
        body.verifiedPushEdges = true
      }
    }
  }
  return body
}

export function projectCodexHistoryTurn(
  segment: string,
  source: Record<string, unknown>,
  userItemId?: string
) {
  const lifecycle = historicalTurnLifecycle(segment, source)!
  delete lifecycle.userItemId
  if (userItemId) {
    lifecycle.userItemId = userItemId
  }
  return agentJournalTurnBody(lifecycle)
}

export function codexHistoryMutation(
  attribution: AgentJournalRowAttribution,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  source?: CodexThreadItem
) {
  const mutation = journalLifecycleItemMutation(attribution, identity, body)
  if (body.kind === 'message' && body.role === 'user') {
    mutation.echoOf = null
  }
  if (
    body.kind === 'tool-call' &&
    body.output?.truncated &&
    body.input != null &&
    source?.prActionOutput &&
    readCodexCappedOutputMeta(source, body.output.head)?.digest === body.output.digest
  ) {
    const { urls, updates, omitted } = readRecord(source.prActionOutput)
    if (
      (typeof urls === 'string' || urls === null) &&
      (typeof updates === 'string' || updates === null)
    ) {
      mutation.prActionOutput = {
        urls,
        updates,
        ...(omitted === 'github' || omitted === 'gitlab' ? { omitted } : {})
      }
    }
  } else if (
    body.kind === 'tool-call' &&
    body.output?.truncated &&
    (source?.type === 'dynamicToolCall' || body.incompletePrEvidence || !isCapCut(body.output))
  ) {
    // A sparse completion may retain a preview. Do not serialize a second copy of it.
    mutation.prActionOutput = { urls: null, updates: null, preview: true }
  }
  return mutation
}
