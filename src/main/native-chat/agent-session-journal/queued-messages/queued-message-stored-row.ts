// Unreadable legacy cards remain on disk and must never appear as empty messages.

import type { UnreadAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalMessageBody } from '../../../../shared/agent-session/journal/agent-session-journal-body-admission'
import { readStoredRejectionFact } from '../projection/journal-dispatch-reducer'
import type { QueuedMessageRow } from './queued-message-table'
import { readAgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { storedMessageBody } from '../durable-rows/journal-storage-schema'
import { storageVerdict, strictStorage } from '../durable-rows/journal-storage-strict'

const strictBody = strictStorage(storedMessageBody)

export function readStoredQueuedMessageRow(row: unknown): QueuedMessageRow | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows come from the frozen legacy table; additive columns may be absent in earlier version-four files.
  const record = row as {
    message_id: string
    position: number
    body_json: string
    fingerprint: string
    state: string
    hold_reason?: string | null
    returned_reason?: string | null
    returned_rejection?: string | null
    consumed_as?: string | null
    queued_epoch?: string | null
    queued_sequence?: number | null
    options_json?: string | null
  }
  let body: AgentJournalMessageItem
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked by readAgentJournalMessageBody just below before any use.
    body = JSON.parse(record.body_json) as AgentJournalMessageItem
  } catch {
    return null
  }
  const state = record.state
  // A body key this build does not declare stays on disk with the card, never adopted without it.
  if (
    readAgentJournalMessageBody(body) !== 'readable' ||
    storageVerdict(strictBody, body) === 'newer' ||
    (state !== 'waiting' && state !== 'dispatched' && state !== 'returned' && state !== 'withdrawn')
  ) {
    return null
  }
  return {
    messageId: record.message_id,
    position: record.position,
    body,
    fingerprint: record.fingerprint,
    state,
    holdReason: storedHoldReason(record.hold_reason ?? null),
    returnedReason: record.returned_reason ?? null,
    returnedRejection: storedRejection(record.returned_rejection ?? null),
    consumedAs: record.consumed_as ?? null,
    queuedAt:
      typeof record.queued_epoch === 'string' && typeof record.queued_sequence === 'number'
        ? { epoch: record.queued_epoch, sequence: record.queued_sequence }
        : null,
    ...storedOptions(record.options_json ?? null)
  }
}

/** Invalid execution options must not discard the card. */
function storedOptions(json: string | null): Pick<QueuedMessageRow, 'options' | 'optionsInvalid'> {
  if (json === null) {
    return {}
  }
  try {
    const options = readAgentSessionExecutionOptions(JSON.parse(json))
    return options ? { options } : { optionsInvalid: true }
  } catch {
    return { optionsInvalid: true }
  }
}

/** Legacy per-card reasons now derive from queue pauses. */
const QUEUED_MESSAGE_RETIRED_HOLD_REASONS: ReadonlySet<string> = new Set(['kept', 'stopped'])

function storedHoldReason(stored: string | null): string | null {
  return stored !== null && QUEUED_MESSAGE_RETIRED_HOLD_REASONS.has(stored) ? null : stored
}

function storedRejection(json: string | null): UnreadAgentSessionFailureFact | null {
  if (json === null) {
    return null
  }
  try {
    return readStoredRejectionFact(JSON.parse(json)) ?? null
  } catch {
    // Preserve readable refusal text when the typed fact is malformed.
    return null
  }
}
