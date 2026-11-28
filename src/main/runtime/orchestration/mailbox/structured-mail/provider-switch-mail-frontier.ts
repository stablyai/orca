import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionProviderSwitchBoundary } from '../../../../../shared/agent-session/lifecycle/records/agent-session-provider-selection'
import type { OrchestrationDb } from '../../db/orchestration-db'

export type ProviderSwitchAdmissionFrontier = Pick<
  AgentSessionProviderSwitchBoundary,
  'mailSequence' | 'groupMessageSequence'
>

function readMaxTableSequence(
  db: OrchestrationDb,
  table: 'messages' | 'bot_group_messages'
): number {
  const row = db.db.prepare(`SELECT COALESCE(MAX(sequence), 0) AS max_sequence FROM ${table}`).get()
  const value = Number(row?.max_sequence ?? 0)
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function tableExists(db: OrchestrationDb, name: string): boolean {
  return (
    db.db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(name) !== undefined
  )
}

/** Captures the durable mailbox and room-store sequences already accepted on this host at consent. */
export function readProviderSwitchConsentFrontier(
  db: OrchestrationDb | null,
  sessionId: string
): ProviderSwitchAdmissionFrontier {
  const groupSession = isBotGroupMemberSession(sessionId)
  if (!db) {
    return {
      mailSequence: 0,
      ...(groupSession ? { groupMessageSequence: 0 } : {})
    }
  }
  const mailSequence = readMaxTableSequence(db, 'messages')
  const groupMessageSequence = groupSession
    ? tableExists(db, 'bot_group_messages')
      ? readMaxTableSequence(db, 'bot_group_messages')
      : 0
    : undefined
  return {
    mailSequence,
    ...(groupMessageSequence !== undefined ? { groupMessageSequence } : {})
  }
}

/** Resolves the earliest durable mailbox or room-store sequence behind a native chat send. */
export function readProviderSwitchOperationPosition(
  db: OrchestrationDb | null,
  input: {
    sessionId: string
    clientMessageId: string
    queuedMessageId?: string
    from?: AgentMessageSource
  }
): ProviderSwitchAdmissionFrontier | undefined {
  if (!db) {
    return undefined
  }
  const operationIds = [
    input.clientMessageId,
    ...(input.queuedMessageId && input.queuedMessageId !== input.clientMessageId
      ? [input.queuedMessageId]
      : [])
  ]
  const messageIds = new Set<string>()
  const mail = orchestrationMailNotice(input.from)
  if (mail) {
    for (const member of mail.messages) {
      messageIds.add(member.messageId)
    }
  }
  const opPlaceholders = operationIds.map(() => '?').join(', ')
  for (const row of db.db
    .prepare(
      `SELECT message_id FROM structured_mail_sends WHERE session_id = ? AND operation_id IN (${opPlaceholders})`
    )
    .all(input.sessionId, ...operationIds)) {
    if (typeof row.message_id === 'string' && row.message_id.length > 0) {
      messageIds.add(row.message_id)
    }
  }
  let mailSequence: number | undefined
  if (messageIds.size > 0) {
    const ids = [...messageIds]
    for (let offset = 0; offset < ids.length; offset += 256) {
      const page = ids.slice(offset, offset + 256)
      const row = db.db
        .prepare(
          `SELECT MIN(sequence) AS min_sequence FROM messages WHERE id IN (${page.map(() => '?').join(', ')})`
        )
        .get(...page)
      if (typeof row?.min_sequence === 'number' && Number.isSafeInteger(row.min_sequence)) {
        mailSequence =
          mailSequence === undefined ? row.min_sequence : Math.min(mailSequence, row.min_sequence)
      }
    }
  }
  let groupMessageSequence: number | undefined
  if (
    isBotGroupMemberSession(input.sessionId) &&
    tableExists(db, 'bot_group_operations') &&
    tableExists(db, 'bot_group_messages')
  ) {
    const row = db.db
      .prepare(
        `SELECT MIN(m.sequence) AS min_sequence
         FROM bot_group_operations o
         JOIN bot_group_messages m ON m.id = o.message_id
         WHERE o.operation_id IN (${opPlaceholders})`
      )
      .get(...operationIds)
    if (typeof row?.min_sequence === 'number' && Number.isSafeInteger(row.min_sequence)) {
      groupMessageSequence = row.min_sequence
    }
  }
  if (mailSequence === undefined && groupMessageSequence === undefined) {
    return undefined
  }
  return {
    ...(mailSequence !== undefined ? { mailSequence } : {}),
    ...(groupMessageSequence !== undefined ? { groupMessageSequence } : {})
  }
}

export function providerSwitchFrontierDeps(getDb: () => OrchestrationDb | null) {
  return {
    readConsentAdmissionFrontier: (sessionId: string) =>
      readProviderSwitchConsentFrontier(getDb(), sessionId),
    readOperationAdmissionPosition: (input: {
      sessionId: string
      clientMessageId: string
      queuedMessageId?: string
      from?: AgentMessageSource
    }) => readProviderSwitchOperationPosition(getDb(), input)
  }
}
