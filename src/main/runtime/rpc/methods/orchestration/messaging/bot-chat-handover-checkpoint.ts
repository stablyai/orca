// Host-shaped operation IDs and pending-mutation checkpoint persistence/recovery for one-way
// same-bot chat handovers.
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { canonicalAgentSessionDigest } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { RpcContext } from '../../../core'

export type HandoverCheckpointItem = {
  uid: string
  number: number
  title: string
  chatId: string
}

export type HandoverMutationCheckpoint = {
  v: 1
  kind: 'bot-chat-handover'
  botId: string
  operationId: string
  targetChatId: string
  targetSessionId: string
  targetChatTitle: string | null
  createdChat: boolean
  text: string
  item?: HandoverCheckpointItem
}

/** Chat refusals that leave open whether an earlier handover send was admitted. */
export const HANDOVER_OUTCOME_UNKNOWN_REFUSALS: ReadonlySet<string> = new Set([
  'agent_session_operation_unknown',
  'agent_session_ownership_unknown',
  'agent_session_journal_unreadable',
  'agent_session_owner_restart_failed'
])

const MAX_CACHED_HANDOVER_OPERATION_IDS = 256
const handoverOperationIds = new Map<string, string>()

function cacheHandoverOperationId(key: string, operationId: string): void {
  if (handoverOperationIds.size >= MAX_CACHED_HANDOVER_OPERATION_IDS) {
    const oldest = handoverOperationIds.keys().next().value
    if (oldest !== undefined) {
      handoverOperationIds.delete(oldest)
    }
  }
  handoverOperationIds.set(key, operationId)
}

export function forgetHandoverOperationId(cacheKey: string | undefined): void {
  if (cacheKey) {
    handoverOperationIds.delete(cacheKey)
  }
}

function readCheckpointItem(value: unknown): HandoverCheckpointItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return typeof obj.uid === 'string' &&
    typeof obj.number === 'number' &&
    Number.isSafeInteger(obj.number) &&
    typeof obj.title === 'string' &&
    typeof obj.chatId === 'string'
    ? { uid: obj.uid, number: obj.number, title: obj.title, chatId: obj.chatId }
    : null
}

/** Validates a persisted pending handover checkpoint before resuming after a restart. */
export function readHandoverMutationCheckpoint(
  value: unknown,
  expectedBotId: string
): HandoverMutationCheckpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  if (
    obj.v !== 1 ||
    obj.kind !== 'bot-chat-handover' ||
    obj.botId !== expectedBotId ||
    typeof obj.operationId !== 'string' ||
    parseAgentSessionOperationTimestamp(obj.operationId) === null ||
    typeof obj.targetChatId !== 'string' ||
    typeof obj.targetSessionId !== 'string' ||
    (obj.targetChatTitle !== null && typeof obj.targetChatTitle !== 'string') ||
    typeof obj.createdChat !== 'boolean' ||
    typeof obj.text !== 'string'
  ) {
    return null
  }
  if (obj.item !== undefined) {
    const item = readCheckpointItem(obj.item)
    if (!item) {
      return null
    }
    return {
      v: 1,
      kind: 'bot-chat-handover',
      botId: expectedBotId,
      operationId: obj.operationId,
      targetChatId: obj.targetChatId,
      targetSessionId: obj.targetSessionId,
      targetChatTitle: obj.targetChatTitle,
      createdChat: obj.createdChat,
      text: obj.text,
      item
    }
  }
  return {
    v: 1,
    kind: 'bot-chat-handover',
    botId: expectedBotId,
    operationId: obj.operationId,
    targetChatId: obj.targetChatId,
    targetSessionId: obj.targetSessionId,
    targetChatTitle: obj.targetChatTitle,
    createdChat: obj.createdChat,
    text: obj.text
  }
}

function readCheckpointedOperationId(receipt: string | null | undefined): string | null {
  if (!receipt) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(receipt)
    if (
      parsed &&
      typeof parsed === 'object' &&
      'operationId' in parsed &&
      typeof parsed.operationId === 'string' &&
      parseAgentSessionOperationTimestamp(parsed.operationId) !== null
    ) {
      return parsed.operationId
    }
  } catch {
    return null
  }
  return null
}

function parseSqliteUtcTimestampMs(raw: string | undefined): number | null {
  if (!raw) {
    return null
  }
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`
  const ms = Date.parse(iso)
  return Number.isSafeInteger(ms) && ms >= 1_000_000_000_000 ? ms : null
}

/** Mints a valid host-shaped `<13-digit-ms>-<32-hex>` operation ID once per handover mutation key
 *  so real structured-session admission accepts it and retries reuse the exact same ID. */
export function resolveHandoverOperationId(context: RpcContext): {
  operationId: string
  cacheKey?: string
} {
  const mutation = context.orchestrationMutation
  if (!mutation) {
    return { operationId: mintAgentSessionOperationId(Date.now()) }
  }
  const cacheKey = `${mutation.callerFingerprint}:${mutation.requestId}`
  const cached = handoverOperationIds.get(cacheKey)
  if (cached) {
    return { operationId: cached, cacheKey }
  }
  const row = context.runtime.parts.orchestration
    .getOrchestrationDb()
    .mutationReceipts.getMutationReceipt(mutation.callerFingerprint, mutation.requestId)
  const checkpointed = readCheckpointedOperationId(row?.receipt)
  if (checkpointed) {
    cacheHandoverOperationId(cacheKey, checkpointed)
    return { operationId: checkpointed, cacheKey }
  }
  const now = Date.now()
  const rowMs = parseSqliteUtcTimestampMs(row?.created_at)
  const timestamp =
    rowMs !== null && Math.abs(now - rowMs) < AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS / 2
      ? rowMs
      : now
  const entropy = canonicalAgentSessionDigest({
    domain: 'orchestration:bot-chat-handover',
    callerFingerprint: mutation.callerFingerprint,
    requestId: mutation.requestId
  }).slice(0, 32)
  const operationId = `${String(timestamp).padStart(13, '0')}-${entropy}`
  cacheHandoverOperationId(cacheKey, operationId)
  return { operationId, cacheKey }
}
