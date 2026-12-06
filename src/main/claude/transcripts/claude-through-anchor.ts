import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  claudeRecord,
  claudeText,
  claudeThinkingIdentity,
  claudeToolIdentity,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope,
  type ClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'
import { isCompatibleClaudeSourceContent } from './claude-reused-message-ids'
import {
  claudeTranscriptLeaf,
  readClaudeTranscriptTail,
  type ClaudeTranscriptTail
} from './claude-transcript-tail'

function transcriptRowEnvelope(
  row: Record<string, unknown>,
  providerSessionId: string
): ClaudeMessageEnvelope | null {
  const normalized =
    row.session_id === undefined ? { ...row, session_id: row.sessionId ?? providerSessionId } : row
  return readClaudeMessageEnvelope(normalized)
}

/** True when the initial `throughMessage` run in `rows` contains a block compatible with `savedBody`. */
export function matchesClaudeThroughAnchor(
  rows: readonly Record<string, unknown>[],
  providerSessionId: string,
  throughMessage: string,
  leafIndex: number,
  savedBody: AgentJournalItemBody
): boolean {
  let position = 0
  for (const row of rows) {
    const id = row.type === 'assistant' ? claudeText(claudeRecord(row.message)?.id) : null
    if (id !== throughMessage) {
      if (position > 0) {
        break
      }
      continue
    }
    const index = typeof row.apiBlockIndex === 'number' ? row.apiBlockIndex : position
    position += 1
    if (index === leafIndex) {
      const envelope = transcriptRowEnvelope(row, providerSessionId)
      return envelope !== null && isCompatibleClaudeSourceContent(savedBody, envelope)
    }
  }
  return false
}

function anchorParentJournalKeys(
  providerSessionId: string,
  parent: { uuid: string; row?: Record<string, unknown> }
): { keys: string[]; promptUuids: string[]; verifiable: boolean } {
  const keys = [
    agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid: parent.uuid }),
    agentJournalItemKey(claudeThinkingIdentity(providerSessionId, parent.uuid))
  ]
  const row = parent.row
  if (!row) {
    return { keys, promptUuids: [parent.uuid], verifiable: true }
  }
  if (row.type !== 'user' && row.type !== 'assistant') {
    return { keys, promptUuids: [], verifiable: false }
  }
  const envelope = transcriptRowEnvelope(row, providerSessionId)
  if (!envelope) {
    return { keys, promptUuids: row.type === 'user' ? [parent.uuid] : [], verifiable: false }
  }
  if (row.type === 'assistant' && envelope.messageId) {
    const idx = typeof row.apiBlockIndex === 'number' ? row.apiBlockIndex : 0
    keys.push(
      agentJournalItemKey({
        provider: 'claude',
        sessionId: providerSessionId,
        uuid: claudeSourceBlockId(envelope.messageId, idx)
      })
    )
    for (const tool of claudeToolUses(envelope)) {
      keys.push(agentJournalItemKey(claudeToolIdentity(providerSessionId, tool.id)))
    }
    return { keys, promptUuids: [], verifiable: true }
  }
  const results = claudeToolResults(envelope)
  if (results.length > 0) {
    for (const result of results) {
      keys.push(agentJournalItemKey(claudeToolIdentity(providerSessionId, result.toolUseId)))
    }
    return { keys, promptUuids: [], verifiable: true }
  }
  return {
    keys,
    promptUuids: row.isMeta === true ? [] : [parent.uuid],
    verifiable: row.isMeta !== true
  }
}

/** Reads a transcript tail and rejects a `throughMessage` anchor that conflicts with the saved `block:` row or its causal parent. */
export async function readVerifiedClaudeTranscriptTail(input: {
  filePath: string
  providerSessionId: string
  leaf: string
  skip: boolean
  check: () => void
  readSaved: (
    keys: readonly string[],
    signal?: AbortSignal
  ) => Promise<readonly { key?: string; item?: AgentJournalRenderItem | null }[]>
  readPrompts?: (
    uuids: readonly string[],
    signal?: AbortSignal
  ) => Promise<readonly { uuid: string; itemId?: string }[]>
  signal?: AbortSignal
}): Promise<{
  tail: ClaudeTranscriptTail | null
  leafAbsent: boolean
  reusedThroughIds: Set<string>
  afterSavedLeaf: boolean
}> {
  const leafSpec = claudeTranscriptLeaf(input.leaf)
  const reusedThroughIds = new Set<string>()
  let leafAbsent = input.skip
  let tail = input.skip
    ? null
    : await readClaudeTranscriptTail({
        filePath: input.filePath,
        leafUuid: input.leaf,
        ...leafSpec,
        check: input.check,
        onReusedThrough: (id) => reusedThroughIds.add(id),
        onLeafAbsent: () => {
          leafAbsent = true
        }
      })
  input.check()
  if (tail && leafSpec.throughMessage !== undefined) {
    const leafIndex = Number(input.leaf.slice(input.leaf.lastIndexOf(':') + 1))
    if (Number.isInteger(leafIndex)) {
      const savedKey = agentJournalItemKey({
        provider: 'claude',
        sessionId: input.providerSessionId,
        uuid: input.leaf
      })
      const savedEntries = await input.readSaved([savedKey], input.signal)
      const savedEntry =
        savedEntries.find((entry) => entry.key === savedKey || entry.item?.itemId === savedKey) ??
        savedEntries[0]
      input.check()
      let rejected = false
      let parentVerified = false
      if (savedEntry?.item && input.readPrompts && tail.throughAnchorParent?.uuid) {
        const parentLookup = anchorParentJournalKeys(
          input.providerSessionId,
          tail.throughAnchorParent
        )
        if (parentLookup.verifiable) {
          const prompts =
            parentLookup.promptUuids.length > 0
              ? await input.readPrompts(parentLookup.promptUuids, input.signal)
              : []
          const lookupKeys = [
            ...parentLookup.keys,
            ...prompts.flatMap((entry) => (entry.itemId ? [entry.itemId] : []))
          ]
          const lookupSet = new Set(lookupKeys)
          const parentEntries =
            lookupKeys.length > 0 ? await input.readSaved(lookupKeys, input.signal) : []
          input.check()
          const savedSeq = savedEntry.item.sequence
          parentVerified =
            prompts.some((entry) => entry.itemId === undefined) ||
            parentEntries.some(
              (entry) =>
                entry.item != null &&
                (entry.key === undefined || lookupSet.has(entry.key)) &&
                entry.item.itemId !== savedKey &&
                entry.item.sequence <= savedSeq
            )
          if (!parentVerified) {
            rejected = true
          }
        }
      }
      const savedRunning =
        savedEntry?.item?.body.kind === 'message' && savedEntry.item.body.state === 'running'
      if (
        !rejected &&
        savedEntry?.item != null &&
        (!parentVerified || savedRunning) &&
        !matchesClaudeThroughAnchor(
          tail.rows,
          input.providerSessionId,
          leafSpec.throughMessage,
          leafIndex,
          savedEntry.item.body
        )
      ) {
        rejected = true
      }
      if (rejected) {
        reusedThroughIds.add(leafSpec.throughMessage)
        leafAbsent = true
        tail = null
      }
    }
  }
  return {
    tail,
    leafAbsent,
    reusedThroughIds,
    afterSavedLeaf: tail !== null && leafSpec.throughMessage === undefined
  }
}
