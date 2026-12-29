import {
  isTextBlock,
  NATIVE_CHAT_ROLES,
  NATIVE_CHAT_SOURCE_PRIORITY,
  type NativeChatMessage,
  type NativeChatSession,
  type NativeChatSessionStatus
} from '../../../../../../../shared/native-chat/native-chat-types'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  compareNativeChatDisplayMessages as compareMessages,
  orderNativeChatDisplayEntries as orderEntries,
  orderNativeChatDisplayMessages as orderMessages
} from '../../../../../../../shared/native-chat/transcript/messages/native-chat-message-order'
import {
  imageTranscriptUnitPrompt,
  nativeChatImageTranscriptUnits,
  normalizeImageTranscriptMessages
} from '../../../../../../../shared/native-chat/transcript/images/native-chat-image-transcript-markers'

/** For the same turn, prefer transcript over hook over scrape. */
export type NativeChatSources = {
  transcript?: NativeChatMessage[]
  hook?: NativeChatMessage[]
  scrape?: NativeChatMessage[]
}

export type AssembleNativeChatSessionInput = {
  sources: NativeChatSources
  sessionId: string | null
  agent: AgentType
  /** Without an override, surviving messages mean ready and no messages mean empty. */
  status?: NativeChatSessionStatus
  error?: string
}

const TOOL_RESULT_PREFIX = 'tool::result:'
const TURN_PREFIXES = ['turn:', ...NATIVE_CHAT_ROLES.map((role) => `${role}:`)]

// Hash the original output string unless it could collide with another turn's key.
function outputKey(output: string): string {
  return TURN_PREFIXES.some((prefix) => output.startsWith(prefix))
    ? TOOL_RESULT_PREFIX + output
    : output
}

// A multi-block row can have the same key as a single result.
function toolKey(key: string): string {
  return key.startsWith(TOOL_RESULT_PREFIX) ? outputKey(key.slice(TOOL_RESULT_PREFIX.length)) : key
}

// Deduplicate explicit turn ids or normalized content only across sources; omit timestamps because scrape copies lack them.
function turnKey(message: NativeChatMessage): string {
  if (message.turnId) {
    return `turn:${message.turnId}`
  }
  const first = message.blocks[0]
  if (message.blocks.length === 1 && first?.type === 'text' && typeof first.text === 'string') {
    const text = normalizeTurnText(first.text)
    const key = `${message.role}:${text}:`
    return message.role === 'tool' ? toolKey(key) : key
  }
  if (
    message.role === 'tool' &&
    message.blocks.length === 1 &&
    first?.type === 'tool-result' &&
    typeof first.output === 'string'
  ) {
    return outputKey(first.output)
  }
  const texts: string[] = []
  for (const block of message.blocks) {
    if (isTextBlock(block)) {
      texts.push(block.text)
    }
  }
  // Digest non-text blocks so distinct tool-only turns cannot share an empty-content key.
  const key = `${message.role}:${normalizeTurnText(texts.join(' '))}:${nonTextBlockDigest(message)}`
  return message.role === 'tool' ? toolKey(key) : key
}

function normalizeTurnText(text: string): string {
  // Collapse runs and replace lone non-space whitespace without rebuilding every word boundary.
  return text
    .toLowerCase()
    .replace(/\s(?:\s+|(?<! ))/g, ' ')
    .trim()
}

function nonTextBlockDigest(message: NativeChatMessage): string {
  const parts: string[] = []
  for (const block of message.blocks) {
    if (block.type === 'tool-call') {
      parts.push(`call:${block.name}:${stableStringify(block.input)}`)
    } else if (block.type === 'tool-result') {
      parts.push(`result:${block.output}`)
    } else if (block.type === 'image-ref') {
      parts.push(`image:${block.path ?? block.url ?? block.alt ?? ''}`)
    }
  }
  return parts.join('|')
}

function stableStringify(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function supersedes(candidate: NativeChatMessage, existing: NativeChatMessage): boolean {
  const candidateRank = NATIVE_CHAT_SOURCE_PRIORITY[candidate.source]
  const existingRank = NATIVE_CHAT_SOURCE_PRIORITY[existing.source]
  return candidateRank > existingRank
}

export function assembleNativeChatSession(
  input: AssembleNativeChatSessionInput
): NativeChatSession {
  const { sources, sessionId, agent, status, error } = input

  // Prefer higher-priority sources; sort before image folding to preserve equal-time companion/prompt order.
  const ordered: NativeChatMessage[] = [
    ...normalizeImageTranscriptMessages(sortForImageNormalization(sources.transcript ?? [])),
    ...(sources.hook ?? []),
    ...normalizeImageTranscriptMessages(sortForImageNormalization(sources.scrape ?? []))
  ]

  const byId = new Map<string, NativeChatMessage>()
  const byTurn = new Map<string, NativeChatMessage>()

  for (const message of ordered) {
    mergeOne(byId, byTurn, message)
  }

  const messages = orderMessages(Array.from(byId.values()))

  const derivedStatus: NativeChatSessionStatus = messages.length === 0 ? 'empty' : 'ready'

  return {
    messages,
    status: status ?? derivedStatus,
    sessionId,
    agent,
    ...(error ? { error } : {})
  }
}

type ImageNormalizationUnit = {
  messages: NativeChatMessage[]
  sortKey: NativeChatMessage
}

// Keep adjacent image companion/prompt pairs atomic; global companion ranking could cross-fold equal-time turns.
export function sortForImageNormalization(
  messages: readonly NativeChatMessage[]
): readonly NativeChatMessage[] {
  // Restore file adjacency before supplemental rows can be inserted between image companions.
  const sourceOrdered = messages.some((message) => message.transcriptOrder !== undefined)
    ? Array.from(messages).sort(compareMessages)
    : messages
  const units: ImageNormalizationUnit[] = nativeChatImageTranscriptUnits(sourceOrdered).map(
    (members) => ({
      messages: members,
      sortKey: imageTranscriptUnitPrompt(members) ?? members[0]!
    })
  )

  const sorted = orderEntries(units, (unit) => unit.sortKey).flatMap((unit) => unit.messages)
  return sorted.every((message, index) => message === messages[index]) ? messages : sorted
}

/** Share id-first, cross-source turn-key deduplication between full and incremental assembly. */
export function mergeOne(
  byId: Map<string, NativeChatMessage>,
  byTurn: Map<string, NativeChatMessage>,
  message: NativeChatMessage
): void {
  const existingById = byId.get(message.id)
  if (existingById) {
    if (supersedes(message, existingById)) {
      replace(byId, byTurn, existingById, message)
    }
    return
  }
  const key = turnKey(message)
  const existingByTurn = byTurn.get(key)
  if (existingByTurn && existingByTurn.source !== message.source) {
    if (supersedes(message, existingByTurn)) {
      replace(byId, byTurn, existingByTurn, message)
    }
    return
  }
  // One same-key representative suffices for cross-source lookup; byId retains distinct same-source rows.
  byId.set(message.id, message)
  byTurn.set(key, message)
}

function replace(
  byId: Map<string, NativeChatMessage>,
  byTurn: Map<string, NativeChatMessage>,
  old: NativeChatMessage,
  next: NativeChatMessage
): void {
  byId.delete(old.id)
  byTurn.delete(turnKey(old))
  byId.set(next.id, next)
  byTurn.set(turnKey(next), next)
}
