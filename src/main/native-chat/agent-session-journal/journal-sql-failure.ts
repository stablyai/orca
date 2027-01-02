import { isSqliteCorruption, sqliteErrcode } from '../../sqlite/sqlite-read-failure'
import { storageCapacityErrorCode } from '#shared/errors/storage-capacity-error'
import { AgentSessionJournalError, JournalOutcomeDecodeError } from './writing/journal-write-guards'
import { JournalDamageError, JournalUnreleasedSchemaError } from './replay/journal-open-failure'
import { CommandReceiptExistsError } from './writing/command-receipt-transaction'
import { AgentSessionAttachmentExpiredError } from '../agent-session-attachments/agent-session-attachment-claims'
import {
  JournalHostFactsNeededError,
  type JournalHostFactsNeeded
} from './writing/journal-writer-host-facts'
import {
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError,
  type QueuedMessageNotOwedReason
} from './queued-messages/queued-message-consume-error'
import {
  AgentSessionRefusalError,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { errorMessage } from '#shared/errors/error-message'

export type JournalSqlFailure = {
  name: string
  message: string
  code?: string
  errcode?: number
  sourceContent?: JournalSourceContent
  receipt?: CommandReceiptExistsError['result']
  refusal?: AgentSessionWireRefusal
  expired?: AgentSessionAttachmentExpiredError['expired']
  needs?: JournalHostFactsNeeded
  /** Queue refusals keep their identity for the host's retry and refusal paths. */
  queued?: {
    messageId: string
    expected?: 'waiting' | 'returned'
    owed?: QueuedMessageNotOwedReason
  }
}

type JournalSourceContent = 'journalCorrupt' | 'journalWrittenByNewerOrca'
const SOURCE_CONTENT = Symbol('journal source content diagnosis')

/** Only the original-source preparation transport supplies this marker. */
export function journalSqlSourceContent(error: unknown): JournalSourceContent | undefined {
  if (error instanceof Error && SOURCE_CONTENT in error) {
    const content = error[SOURCE_CONTENT]
    if (content === 'journalCorrupt' || content === 'journalWrittenByNewerOrca') {
      return content
    }
  }
  return undefined
}

/** The original journal's own content failed, not the transport or this process's lifecycle. */
export function isJournalSqlSourceContentFailure(error: unknown): boolean {
  return journalSqlSourceContent(error) !== undefined
}

export function journalSqlSourceFailure(error: unknown): JournalSqlFailure {
  const failure = journalSqlFailure(error)
  if (isSqliteCorruption(error)) {
    failure.sourceContent = 'journalCorrupt'
  }
  const refusal = failure.refusal
  if (refusal?.code === 'agent_session_journal_unreadable') {
    const reason = refusal.details?.reason
    if (reason === 'journalCorrupt' || reason === 'journalWrittenByNewerOrca') {
      failure.sourceContent = reason
    }
  }
  return failure
}

function errorErrcode(error: unknown, seen = new Set<object>()): number | undefined {
  if (!error || typeof error !== 'object' || seen.has(error)) {
    return undefined
  }
  seen.add(error)
  const errcode = sqliteErrcode(error)
  if (errcode !== null) {
    return errcode
  }
  return 'cause' in error ? errorErrcode(error.cause, seen) : undefined
}

export function journalSqlFailure(error: unknown): JournalSqlFailure {
  return {
    name: error instanceof Error ? error.name : 'Error',
    message: errorMessage(error),
    // A wrapped SQLITE_FULL or ENOSPC keeps its code, so the host can tell a full disk.
    code:
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : (storageCapacityErrorCode(error) ?? undefined),
    errcode: errorErrcode(error),
    sourceContent: journalSqlSourceContent(error),
    receipt: error instanceof CommandReceiptExistsError ? error.result : undefined,
    refusal: error instanceof AgentSessionRefusalError ? error.refusal : undefined,
    expired: error instanceof AgentSessionAttachmentExpiredError ? error.expired : undefined,
    needs: error instanceof JournalHostFactsNeededError ? error.needs : undefined,
    queued:
      error instanceof QueuedMessageNotConsumableError
        ? { messageId: error.messageId, expected: error.expected }
        : error instanceof QueuedMessageNotOwedError
          ? { messageId: error.messageId, owed: error.owed }
          : undefined
  }
}

/** Error identity is part of the host's existing retry/refusal contract. */
export function restoreJournalSqlFailure(error: JournalSqlFailure): Error {
  const restored = restoreFailure(error)
  if (error.sourceContent) {
    Object.defineProperty(restored, SOURCE_CONTENT, { value: error.sourceContent })
  }
  return restored
}

function restoreFailure(error: JournalSqlFailure): Error {
  if (error.expired) {
    return new AgentSessionAttachmentExpiredError(error.expired)
  }
  if (error.receipt) {
    return new CommandReceiptExistsError(error.receipt)
  }
  if (error.refusal) {
    return new AgentSessionRefusalError(error.refusal)
  }
  if (error.needs) {
    return new JournalHostFactsNeededError(error.needs)
  }
  if (error.queued?.expected) {
    return new QueuedMessageNotConsumableError(error.queued.messageId, error.queued.expected)
  }
  if (error.queued?.owed) {
    return new QueuedMessageNotOwedError(error.queued.messageId, error.queued.owed)
  }
  switch (error.name) {
    case 'JournalDamageError':
      return new JournalDamageError(error.message)
    case 'JournalUnreleasedSchemaError':
      return new JournalUnreleasedSchemaError(error.message)
    case 'JournalOutcomeDecodeError':
      return new JournalOutcomeDecodeError(error.message)
    case 'AgentSessionJournalError': {
      const code = error.code
      if (
        code === 'journal_read_only' ||
        code === 'journal_stale_fence' ||
        code === 'journal_closed' ||
        code === 'journal_submission_exists' ||
        code === 'journal_row_rejected'
      ) {
        return new AgentSessionJournalError(code, error.message)
      }
    }
  }
  return Object.assign(new Error(error.message), error)
}

export const JOURNAL_CHAT_NEEDS_CONVERSION_MESSAGE = 'chat needs conversion before reading'

export function isJournalNeedsConversionError(error: unknown): boolean {
  return error instanceof Error && error.message === JOURNAL_CHAT_NEEDS_CONVERSION_MESSAGE
}

export const JOURNAL_READER_START_TIMEOUT_CODE = 'journal_reader_start_timeout'
export const JOURNAL_READER_START_TIMEOUT_MS = 10_000

export function journalReaderStartTimeoutError(): Error {
  return Object.assign(
    new Error(`journal SQL reader did not open within ${JOURNAL_READER_START_TIMEOUT_MS} ms`),
    {
      code: JOURNAL_READER_START_TIMEOUT_CODE
    }
  )
}

export type JournalWriterSettled<T = unknown> = { value: T } | { failure: JournalSqlFailure }
