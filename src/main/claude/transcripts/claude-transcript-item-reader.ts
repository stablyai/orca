import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { HISTORY_CATCH_UP_MAX_OPERATIONS } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'
import { createJournalHistoryItems } from '../../native-chat/agent-session-journal/journal-history-items'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'
import {
  claudeMessageIdentity,
  claudeRecord,
  claudeText,
  claudeThinkingIdentity,
  claudeToolIdentity,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import { claudeTranscriptRowFrame } from './claude-local-command-reply'
import { claudeCompactionIdentity } from '../structured/journal/claude-journal-compactions'
import { isWholeOfCutOutput } from '../../native-chat/agent-session-journal/journal-tool-output-cap'

/** The newest saved root row Claude's transcript names, as the chat holds it: its uuid. */
export async function newestClaudeRow(
  reads: Pick<AgentSessionJournalReads, 'visitItems'>,
  providerSessionId: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  let newest: { uuid: string; sequence: number; index: number } | undefined
  await reads.visitItems(
    { kinds: ['message'], ...(signal ? { signal } : {}) },
    (key, sequence, _body, linkage, item) => {
      const identity = parseAgentJournalItemKey(key)
      if (
        !isRootAgentJournalItem(linkage) ||
        identity?.provider !== 'claude' ||
        identity.sessionId !== providerSessionId
      ) {
        return
      }
      const index = item.sequenceIndex ?? 0
      if (
        !newest ||
        sequence > newest.sequence ||
        (sequence === newest.sequence && index > newest.index)
      ) {
        newest = { uuid: identity.uuid, sequence, index }
      }
    }
  )
  return newest?.uuid
}

/** Prompt UUID candidates for a transcript row; non-user rows never match native user prompts. */
export function claudeTranscriptPromptUuids(row: Record<string, unknown>): string[] {
  if (row.type !== 'user' && row.type !== 'attachment') {
    return []
  }
  const attachment = row.attachment
  const source =
    attachment && typeof attachment === 'object' && 'source_uuid' in attachment
      ? attachment.source_uuid
      : undefined
  return [row.uuid, source].filter((uuid): uuid is string => typeof uuid === 'string')
}

/** Every saved item used by the projection is a conditional commit dependency, even if equal. */
export async function createClaudeTranscriptItemReader(
  reads: Pick<AgentSessionJournalReads, 'historyItems' | 'claudeHistoryPrompts'>,
  sessionId: string,
  promptUuids: readonly string[],
  itemIds: readonly string[],
  /** The running turn this import itself catches up (a gone run's): its rows may join it. */
  ownRunningTurnItemId?: string,
  signal?: AbortSignal
) {
  const dependencies = new Map<string, AgentJournalRenderItem>()
  const journal = createJournalHistoryItems()
  const loaded = new Set<string>()
  const checkedPrompts = new Set<string>()
  const initialPromptUuids = [...new Set(promptUuids)]
  const localPrompts = new Map(
    (initialPromptUuids.length
      ? await reads.claudeHistoryPrompts(sessionId, initialPromptUuids, signal)
      : []
    ).map(({ uuid, itemId }) => [uuid, itemId])
  )
  for (const uuid of initialPromptUuids) {
    checkedPrompts.add(uuid)
  }
  const load = async (keys: readonly string[]) => {
    const missing = keys.filter((key) => !loaded.has(key))
    if (!missing.length) {
      return
    }
    const items = await reads.historyItems(missing, { signal })
    journal.adopt(items)
    for (const { key } of items) {
      loaded.add(key)
    }
  }
  const initialKeys = [...itemIds, ...localPrompts.values()]
  const initial = initialKeys.length
    ? await reads.historyItems(initialKeys, {
        includeOpeners: true,
        signal
      })
    : []
  journal.adopt(initial)
  for (const { key } of initial) {
    loaded.add(key)
  }
  const saved = (key: string) => {
    const held = dependencies.get(key)
    if (held) {
      return held
    }
    const item = journal.item(key)
    if (item) {
      dependencies.set(key, item)
    }
    if (dependencies.size > HISTORY_CATCH_UP_MAX_OPERATIONS) {
      throw new Error('too-large')
    }
    return item
  }
  // Lost acknowledgements lose aliases, but the prompt UUID can still name its saved submission.
  const localPrompt = (uuid: string) => {
    const key = localPrompts.get(uuid)
    // Depend on the persisted key, without creating a provider alias or acknowledging delivery.
    return key ? saved(key) : null
  }
  const scopeOf = (item: AgentJournalRenderItem): AgentJournalTurnScope => {
    const scope = item.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
    if (scope.kind === 'turn') {
      const parent = saved(scope.turnItemId)
      const running = parent?.body.kind === 'turn' && parent.body.state === 'running'
      if (
        !parent ||
        parent.body.kind !== 'turn' ||
        (running && scope.turnItemId !== ownRunningTurnItemId)
      ) {
        throw new Error('unsettled-history-turn')
      }
    }
    return scope
  }
  const promptScope = (item: AgentJournalRenderItem, queued: boolean) => {
    if (queued) {
      const scope = scopeOf(item)
      return scope.kind === 'turn' ? scope : undefined
    }
    let scope: AgentJournalTurnScope | undefined
    for (const turnItemId of journal.openedTurnIds(item.itemId)) {
      if (saved(turnItemId)) {
        scope = scopeOf({ ...item, turnScope: { kind: 'turn', turnItemId } })
      }
    }
    return scope
  }
  const loadRows = async (rows: readonly Record<string, unknown>[], providerSessionId: string) => {
    const unchecked = [
      ...new Set(
        rows.flatMap(claudeTranscriptPromptUuids).filter((uuid) => !checkedPrompts.has(uuid))
      )
    ]
    const prompts = unchecked.length
      ? await reads.claudeHistoryPrompts(sessionId, unchecked, signal)
      : []
    for (const uuid of unchecked) {
      checkedPrompts.add(uuid)
    }
    for (const { uuid, itemId } of prompts) {
      localPrompts.set(uuid, itemId)
    }
    const keys = [
      ...new Set([
        ...rows.flatMap((row) => claudeTranscriptItemKeys(row, providerSessionId)),
        ...prompts.map(({ itemId }) => itemId)
      ])
    ]
    const missing = keys.filter((key) => !loaded.has(key))
    if (missing.length) {
      const items = await reads.historyItems(missing, { includeOpeners: true, signal })
      journal.adopt(items)
      for (const { key } of items) {
        loaded.add(key)
      }
    }
  }
  const loadRow = (row: Record<string, unknown>, providerSessionId: string) =>
    loadRows([row], providerSessionId)
  return { saved, localPrompt, scopeOf, promptScope, dependencies, load, loadRow, loadRows }
}

export type ClaudeTranscriptItemReader = Awaited<
  ReturnType<typeof createClaudeTranscriptItemReader>
>

/** Source matches must be read before the synchronous transcript translator chooses its scope. */
export function claudeTranscriptItemKeys(
  row: Record<string, unknown>,
  providerSessionId: string
): string[] {
  const frame = claudeTranscriptRowFrame(row)
  if (!frame) {
    return []
  }
  const keys: string[] = []
  const boundary = claudeCompactionIdentity(frame)
  if (boundary) {
    keys.push(agentJournalItemKey(boundary))
  }
  const envelope = readClaudeMessageEnvelope(frame)
  if (envelope?.role === 'assistant') {
    if (envelope.messageId && typeof row.apiBlockIndex === 'number') {
      keys.push(
        agentJournalItemKey({
          provider: 'claude',
          sessionId: envelope.sessionId,
          uuid: claudeSourceBlockId(envelope.messageId, row.apiBlockIndex)
        })
      )
    }
    keys.push(
      agentJournalItemKey(
        envelope.content.some((part) => claudeRecord(part)?.type === 'thinking')
          ? claudeThinkingIdentity(envelope.sessionId, envelope.uuid)
          : claudeMessageIdentity(envelope)
      )
    )
  }
  if (envelope) {
    for (const tool of claudeToolUses(envelope)) {
      keys.push(agentJournalItemKey(claudeToolIdentity(envelope.sessionId, tool.id)))
    }
    for (const result of claudeToolResults(envelope)) {
      keys.push(agentJournalItemKey(claudeToolIdentity(envelope.sessionId, result.toolUseId)))
    }
  }
  const { decoded } = claudeTranscriptPrompt(row, envelope, providerSessionId)
  if (decoded) {
    const sourceUuid =
      row.type === 'attachment' ? claudeText(claudeRecord(row.attachment)?.source_uuid) : null
    keys.push(
      agentJournalItemKey({
        provider: 'claude',
        sessionId: providerSessionId,
        uuid: sourceUuid ?? decoded.id
      })
    )
  }
  return keys
}

/** A restored call cannot undo its saved result or discard its original call metadata. */
export function claudeRestoredItemBody(
  body: AgentJournalItemBody,
  existing: AgentJournalItemBody
): AgentJournalItemBody {
  if (body.kind === 'tool-call' && existing.kind === 'tool-call') {
    if (body.state === 'running') {
      return existing
    }
    const restored = { ...existing, ...body, name: existing.name, input: existing.input }
    // The transcript holds the whole of an output the journal saved cut: the saved copy stands.
    return body.output && existing.output && isWholeOfCutOutput(body.output.head, existing.output)
      ? { ...restored, output: existing.output }
      : restored
  }
  if (body.kind === 'message' && body.role === 'reasoning' && existing.kind === 'message') {
    return { ...existing, ...body }
  }
  return body
}
