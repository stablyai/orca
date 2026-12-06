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
): {
  directKeys: string[]
  sourceBlockKey: string | null
  sourceEnvelope: ClaudeMessageEnvelope | null
  promptUuids: string[]
  verifiable: boolean
} {
  const directKeys = [
    agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid: parent.uuid }),
    agentJournalItemKey(claudeThinkingIdentity(providerSessionId, parent.uuid))
  ]
  const row = parent.row
  if (!row) {
    return {
      directKeys,
      sourceBlockKey: null,
      sourceEnvelope: null,
      promptUuids: [parent.uuid],
      verifiable: true
    }
  }
  if (row.type !== 'user' && row.type !== 'assistant') {
    return {
      directKeys,
      sourceBlockKey: null,
      sourceEnvelope: null,
      promptUuids: [],
      verifiable: false
    }
  }
  const envelope = transcriptRowEnvelope(row, providerSessionId)
  if (!envelope) {
    return {
      directKeys,
      sourceBlockKey: null,
      sourceEnvelope: null,
      promptUuids: row.type === 'user' ? [parent.uuid] : [],
      verifiable: false
    }
  }
  if (row.type === 'assistant' && envelope.messageId) {
    const toolUses = claudeToolUses(envelope)
    for (const tool of toolUses) {
      directKeys.push(agentJournalItemKey(claudeToolIdentity(providerSessionId, tool.id)))
    }
    const idx = typeof row.apiBlockIndex === 'number' ? row.apiBlockIndex : 0
    // A tool-use parent must verify via its frame UUID or tool ID, never via an older text block.
    const sourceBlockKey =
      toolUses.length === 0
        ? agentJournalItemKey({
            provider: 'claude',
            sessionId: providerSessionId,
            uuid: claudeSourceBlockId(envelope.messageId, idx)
          })
        : null
    return {
      directKeys,
      sourceBlockKey,
      sourceEnvelope: sourceBlockKey ? envelope : null,
      promptUuids: [],
      verifiable: true
    }
  }
  const results = claudeToolResults(envelope)
  if (results.length > 0) {
    for (const result of results) {
      directKeys.push(agentJournalItemKey(claudeToolIdentity(providerSessionId, result.toolUseId)))
    }
    return {
      directKeys,
      sourceBlockKey: null,
      sourceEnvelope: null,
      promptUuids: [],
      verifiable: true
    }
  }
  return {
    directKeys,
    sourceBlockKey: null,
    sourceEnvelope: null,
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
  /** True when the caller can fall back to full transcript recovery on a reused `throughMessage`. */
  canRecoverFull?: boolean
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
  throughMessage?: string
}> {
  const leafSpec = claudeTranscriptLeaf(input.leaf)
  const reusedThroughIds = new Set<string>()
  const keepReusedTail = input.canRecoverFull === false
  let leafAbsent = input.skip
  let tail = input.skip
    ? null
    : await readClaudeTranscriptTail({
        filePath: input.filePath,
        leafUuid: input.leaf,
        ...leafSpec,
        keepReusedTail,
        check: input.check,
        onReusedThrough: (id) => reusedThroughIds.add(id),
        onLeafAbsent: () => {
          leafAbsent = true
        }
      })
  input.check()
  if (tail && leafSpec.throughMessage !== undefined && reusedThroughIds.size === 0) {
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
          const directSet = new Set([
            ...parentLookup.directKeys,
            ...prompts.flatMap((entry) => (entry.itemId ? [entry.itemId] : []))
          ])
          const lookupKeys = parentLookup.sourceBlockKey
            ? [...directSet, parentLookup.sourceBlockKey]
            : [...directSet]
          const parentEntries =
            lookupKeys.length > 0 ? await input.readSaved(lookupKeys, input.signal) : []
          input.check()
          const savedSeq = savedEntry.item.sequence
          parentVerified =
            prompts.some((entry) => entry.itemId === undefined) ||
            parentEntries.some((entry) => {
              if (!entry.item || entry.item.itemId === savedKey || entry.item.sequence > savedSeq) {
                return false
              }
              const entryKey = entry.key ?? entry.item.itemId
              if (directSet.has(entryKey)) {
                return true
              }
              return (
                parentLookup.sourceBlockKey !== null &&
                entryKey === parentLookup.sourceBlockKey &&
                parentLookup.sourceEnvelope !== null &&
                isCompatibleClaudeSourceContent(entry.item.body, parentLookup.sourceEnvelope)
              )
            })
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
        if (!keepReusedTail) {
          tail = null
        }
      }
    }
  }
  const verifiedThrough =
    tail !== null && leafSpec.throughMessage !== undefined && reusedThroughIds.size === 0
  return {
    tail,
    leafAbsent,
    reusedThroughIds,
    afterSavedLeaf: tail !== null && !verifiedThrough,
    ...(verifiedThrough && leafSpec.throughMessage !== undefined
      ? { throughMessage: leafSpec.throughMessage }
      : {})
  }
}
