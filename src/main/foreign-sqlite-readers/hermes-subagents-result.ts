// Keep this Electron-free so both worker and main-process clients can import it.

import {
  NATIVE_CHAT_SUBAGENT_STATES,
  type NativeChatSubagentState
} from '#shared/native-chat/native-chat-types'
import { isPlainRecord } from '#shared/validation/plain-record'

export type HermesSubagentToolCallDelta = {
  id: string
  name: string
  input: unknown
}

export type HermesSubagentMessageDelta = {
  id: number
  segmentId: string
  messageUid?: string
  role: 'user' | 'assistant' | 'tool'
  text?: string
  reasoning?: string
  toolCalls?: HermesSubagentToolCallDelta[]
  toolCallId?: string
  toolError?: boolean
}

export type HermesSubagentSnapshot = {
  id: string
  parentId?: string
  subagentId?: string
  segmentIds: string[]
  startedAt: number
  endedAt?: number
  lastActivityAt?: number
  state: NativeChatSubagentState
  label?: string
  error?: string
  tokens: number
  messages: HermesSubagentMessageDelta[]
  nextCursors: Record<string, number>
  hasMoreMessages: boolean
}

export type HermesSubagentsReadResult = {
  status: 'ok' | 'unchanged' | 'missing' | 'unreadable'
  children: HermesSubagentSnapshot[]
  /** True when MAX_CHILDREN omitted at least one live or tracked-active subagent. */
  activeTruncated?: boolean
}

export type HermesSubagentsQuery = {
  dbPath: string
  parentSessionId: string
  messageCursors: Readonly<Record<string, number>>
  /** Already-drained terminal child IDs whose message history does not need re-querying. */
  skipTerminalIds?: readonly string[]
  /** Tracked active/draining child IDs (and their ancestors) kept ahead of finished history inside the 64-child cap. */
  activeChildIds?: readonly string[]
  /** On initial attach seed, skip reading message bodies for already-terminal subagents. */
  seed?: boolean
  /** Epoch seconds when the observer attached; terminal children ended at/after this are not historical. */
  seedBeforeSec?: number
}

function parseSubagentState(value: unknown): NativeChatSubagentState | undefined {
  return typeof value === 'string'
    ? NATIVE_CHAT_SUBAGENT_STATES.find((state) => state === value)
    : undefined
}

export function hermesSubagentsReadFailure(): HermesSubagentsReadResult {
  return { status: 'unreadable', children: [] }
}

function parseToolCall(value: unknown): HermesSubagentToolCallDelta | null {
  if (
    !isPlainRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    !value.name
  ) {
    return null
  }
  return { id: value.id, name: value.name, input: value.input }
}

function parseMessage(value: unknown): HermesSubagentMessageDelta | null {
  if (
    !isPlainRecord(value) ||
    typeof value.id !== 'number' ||
    !Number.isInteger(value.id) ||
    typeof value.segmentId !== 'string' ||
    (value.role !== 'user' && value.role !== 'assistant' && value.role !== 'tool')
  ) {
    return null
  }
  let toolCalls: HermesSubagentToolCallDelta[] | undefined
  if (value.toolCalls !== undefined) {
    if (!Array.isArray(value.toolCalls)) {
      return null
    }
    toolCalls = []
    for (const item of value.toolCalls) {
      const parsed = parseToolCall(item)
      if (!parsed) {
        return null
      }
      toolCalls.push(parsed)
    }
  }
  return {
    id: value.id,
    segmentId: value.segmentId,
    ...(typeof value.messageUid === 'string' ? { messageUid: value.messageUid } : {}),
    role: value.role,
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...(typeof value.reasoning === 'string' ? { reasoning: value.reasoning } : {}),
    ...(toolCalls ? { toolCalls } : {}),
    ...(typeof value.toolCallId === 'string' ? { toolCallId: value.toolCallId } : {}),
    ...(value.toolError === true ? { toolError: true } : {})
  }
}

function parseChild(value: unknown): HermesSubagentSnapshot | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const state = parseSubagentState(value.state)
  if (
    typeof value.id !== 'string' ||
    !value.id ||
    !state ||
    typeof value.startedAt !== 'number' ||
    !Number.isFinite(value.startedAt) ||
    typeof value.tokens !== 'number' ||
    !Number.isFinite(value.tokens) ||
    typeof value.hasMoreMessages !== 'boolean' ||
    !Array.isArray(value.segmentIds) ||
    !Array.isArray(value.messages) ||
    !isPlainRecord(value.nextCursors)
  ) {
    return null
  }
  const segmentIds: string[] = []
  for (const id of value.segmentIds) {
    if (typeof id !== 'string' || !id) {
      return null
    }
    segmentIds.push(id)
  }
  const messages: HermesSubagentMessageDelta[] = []
  for (const item of value.messages) {
    const parsed = parseMessage(item)
    if (!parsed) {
      return null
    }
    messages.push(parsed)
  }
  const nextCursors: Record<string, number> = {}
  for (const [key, cursor] of Object.entries(value.nextCursors)) {
    if (typeof cursor !== 'number' || !Number.isInteger(cursor) || cursor < 0) {
      return null
    }
    nextCursors[key] = cursor
  }
  return {
    id: value.id,
    ...(typeof value.parentId === 'string' && value.parentId ? { parentId: value.parentId } : {}),
    ...(typeof value.subagentId === 'string' && value.subagentId
      ? { subagentId: value.subagentId }
      : {}),
    segmentIds,
    startedAt: value.startedAt,
    ...(typeof value.endedAt === 'number' && Number.isFinite(value.endedAt)
      ? { endedAt: value.endedAt }
      : {}),
    ...(typeof value.lastActivityAt === 'number' && Number.isFinite(value.lastActivityAt)
      ? { lastActivityAt: value.lastActivityAt }
      : {}),
    state,
    ...(typeof value.label === 'string' && value.label ? { label: value.label } : {}),
    ...(typeof value.error === 'string' && value.error ? { error: value.error } : {}),
    tokens: Math.max(0, Math.trunc(value.tokens)),
    messages,
    nextCursors,
    hasMoreMessages: value.hasMoreMessages
  }
}

export function parseHermesSubagentsReadResult(value: unknown): HermesSubagentsReadResult | null {
  if (
    !isPlainRecord(value) ||
    (value.status !== 'ok' &&
      value.status !== 'unchanged' &&
      value.status !== 'missing' &&
      value.status !== 'unreadable') ||
    !Array.isArray(value.children) ||
    (value.activeTruncated !== undefined && typeof value.activeTruncated !== 'boolean')
  ) {
    return null
  }
  const children: HermesSubagentSnapshot[] = []
  for (const item of value.children) {
    const parsed = parseChild(item)
    if (!parsed) {
      return null
    }
    children.push(parsed)
  }
  return {
    status: value.status,
    children,
    ...(value.activeTruncated === true ? { activeTruncated: true } : {})
  }
}
