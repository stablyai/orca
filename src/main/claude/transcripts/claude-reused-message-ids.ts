import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  claudeMessageIdentity,
  claudeRecord,
  claudeText,
  claudeThinkingIdentity,
  claudeThinkingText,
  type ClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'

/**
 * True when an imported assistant row can legitimately complete a saved streamed `block:<id>:<idx>`
 * row (same role and saved text is a prefix of the incoming block text).
 */
export function isCompatibleClaudeSourceContent(
  savedBody: AgentJournalItemBody,
  envelope: ClaudeMessageEnvelope
): boolean {
  if (savedBody.kind !== 'message') {
    return false
  }
  const thinking = envelope.content.some((part) => claudeRecord(part)?.type === 'thinking')
  const expectedRole = thinking ? 'reasoning' : 'assistant'
  if (savedBody.role !== expectedRole) {
    return false
  }
  const savedText = savedBody.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .trimStart()
  if (savedText.length === 0) {
    return true
  }
  const incomingText = thinking
    ? (claudeThinkingText(envelope) ?? '')
    : envelope.content
        .flatMap((part) => {
          const record = claudeRecord(part)
          const text = record?.type === 'text' ? claudeText(record.text) : null
          return text ? [text] : []
        })
        .join('')
  return incomingText.trimStart().startsWith(savedText)
}

/**
 * Marks each message id the rows show on more than one message. The Messages API issues an id
 * once and emits its blocks in strictly increasing `apiBlockIndex` order under one `requestId`;
 * a repeated or non-increasing index (for a different row uuid) or a second `requestId` proves reuse.
 */
export function createClaudeReusedMessageIdObserver(initial?: Iterable<string>) {
  const reused = new Set<string>(initial)
  const maxIndex = new Map<string, number>()
  const requestIds = new Map<string, string>()
  const seenBlockUuid = new Map<string, string>()
  return {
    has: (messageId: string): boolean => reused.has(messageId),
    mark: (messageId: string): void => {
      reused.add(messageId)
    },
    observe: (row: Record<string, unknown>): void => {
      const id = row.type === 'assistant' ? claudeText(claudeRecord(row.message)?.id) : null
      if (!id) {
        return
      }
      const requestId = claudeText(row.requestId)
      const prevRequestId = requestIds.get(id)
      if (requestId && prevRequestId && prevRequestId !== requestId) {
        reused.add(id)
      } else if (requestId && !prevRequestId) {
        requestIds.set(id, requestId)
      }
      const index = row.apiBlockIndex
      if (typeof index !== 'number') {
        return
      }
      const rowUuid = claudeText(row.uuid)
      const blockKey = `${id}\u0000${index}`
      if (rowUuid !== null && seenBlockUuid.get(blockKey) === rowUuid) {
        return
      }
      const prevMax = maxIndex.get(id)
      if (prevMax !== undefined && index <= prevMax) {
        reused.add(id)
      } else {
        maxIndex.set(id, index)
      }
      if (rowUuid !== null) {
        seenBlockUuid.set(blockKey, rowUuid)
      }
    }
  }
}

/** The saved rows an assistant transcript row can be: its source block, preferred, and its own
 *  frame. A reused id names no source block, as the live stream names none. */
export function claudeTranscriptAssistantIdentities(
  envelope: ClaudeMessageEnvelope,
  row: Record<string, unknown>,
  reusedIds?: { has: (messageId: string) => boolean }
): { source: AgentJournalItemIdentity | null; frame: AgentJournalItemIdentity } {
  const source =
    envelope.messageId &&
    !reusedIds?.has(envelope.messageId) &&
    typeof row.apiBlockIndex === 'number'
      ? {
          provider: 'claude' as const,
          sessionId: envelope.sessionId,
          uuid: claudeSourceBlockId(envelope.messageId, row.apiBlockIndex)
        }
      : null
  const frame = envelope.content.some((part) => claudeRecord(part)?.type === 'thinking')
    ? claudeThinkingIdentity(envelope.sessionId, envelope.uuid)
    : claudeMessageIdentity(envelope)
  return { source, frame }
}

/**
 * Resolve saved identity candidates for an imported assistant row. Keeps reused-id rows off
 * earlier turns' or incompatible source blocks, prevents two rows from claiming one source block,
 * and lets a row revise its own claimed source block or complete a compatible saved partial row.
 */
export function createClaudeImportAssistantIdentityResolver(input: {
  initialReusedIds?: Iterable<string>
  leafRow?: Record<string, unknown>
  saved: (key: string) => AgentJournalRenderItem | null
  fromConversationStart: boolean
  /** True when the tail starts strictly after a saved message leaf (not a `throughMessage` replay). */
  afterSavedLeaf?: boolean
  /** Verified `throughMessage` anchor id; later rows under other ids cannot claim earlier blocks. */
  throughMessage?: string
}) {
  const reusedIds = createClaudeReusedMessageIdObserver(input.initialReusedIds)
  if (input.leafRow) {
    reusedIds.observe(input.leafRow)
  }
  const claimedSourceKeys = new Map<string, string>()
  let turnStartedInImport = input.fromConversationStart
  let unresolvedNewTurn = false
  return {
    observe: reusedIds.observe,
    onPrompt: (resolved: boolean): void => {
      turnStartedInImport = true
      unresolvedNewTurn = !resolved
    },
    resolve: (
      envelope: ClaudeMessageEnvelope,
      row: Record<string, unknown>,
      activeTurnId: string | null
    ): AgentJournalItemIdentity[] => {
      const pastSavedLeaf =
        input.afterSavedLeaf === true ||
        (input.throughMessage !== undefined && envelope.messageId !== input.throughMessage)
      const { source, frame: own } = claudeTranscriptAssistantIdentities(envelope, row, reusedIds)
      const candidateSource: AgentJournalItemIdentity | null =
        source ??
        (envelope.messageId && typeof row.apiBlockIndex === 'number'
          ? {
              provider: 'claude',
              sessionId: envelope.sessionId,
              uuid: claudeSourceBlockId(envelope.messageId, row.apiBlockIndex)
            }
          : null)
      const candidateKey = candidateSource ? agentJournalItemKey(candidateSource) : null
      // A same-uuid revision of an already-claimed source block always keeps its claim.
      if (
        candidateSource &&
        candidateKey &&
        claimedSourceKeys.get(candidateKey) === envelope.uuid
      ) {
        return [candidateSource, own]
      }
      if (!source) {
        if (
          !pastSavedLeaf &&
          !unresolvedNewTurn &&
          candidateSource &&
          candidateKey &&
          !claimedSourceKeys.has(candidateKey) &&
          !input.saved(agentJournalItemKey(own))
        ) {
          const savedSource = input.saved(candidateKey)
          const sameTurn =
            savedSource?.turnScope?.kind === 'turn' && activeTurnId !== null
              ? savedSource.turnScope.turnItemId === activeTurnId
              : input.fromConversationStart
          if (
            savedSource &&
            sameTurn &&
            isCompatibleClaudeSourceContent(savedSource.body, envelope)
          ) {
            claimedSourceKeys.set(candidateKey, envelope.uuid)
            return [candidateSource, own]
          }
        }
        return [own]
      }
      const sourceKey = candidateKey!
      // A saved frame row is this reply's alone; its id's source block can be another reply's.
      if (input.saved(agentJournalItemKey(own)) || claimedSourceKeys.has(sourceKey)) {
        return [own]
      }
      const savedSource = input.saved(sourceKey)
      const sameTurnAsSaved =
        savedSource?.turnScope?.kind === 'turn' &&
        activeTurnId !== null &&
        savedSource.turnScope.turnItemId === activeTurnId
      const completesRunningSource =
        sameTurnAsSaved &&
        savedSource?.body.kind === 'message' &&
        savedSource.body.state === 'running' &&
        isCompatibleClaudeSourceContent(savedSource.body, envelope)
      const fromEarlierStep =
        savedSource !== null &&
        ((pastSavedLeaf && !turnStartedInImport && !completesRunningSource) ||
          (unresolvedNewTurn && savedSource.turnScope?.kind === 'turn') ||
          (savedSource.turnScope?.kind === 'turn' &&
            activeTurnId !== null &&
            savedSource.turnScope.turnItemId !== activeTurnId))
      if (fromEarlierStep) {
        if (envelope.messageId) {
          reusedIds.mark(envelope.messageId)
        }
        return [own]
      }
      claimedSourceKeys.set(sourceKey, envelope.uuid)
      return [source, own]
    }
  }
}
