import { holdAttachmentClaim, settleAttachmentClaim } from './writing/journal-attachment-holds'
import { journalLegacyFailureKey } from './database/journal-legacy-source'
import { journalDatabasePath } from './database/journal-host-database'
import { captureJournalLegacySourceReceipt } from './database/journal-legacy-source-capture'
import type { JournalLegacyCustody, JournalUploadCustody } from './database/journal-legacy-custody'
import { journalForkAttachmentHeld } from './forks/journal-fork-stage-state'
import { agentSessionAttachmentStoreRoot } from '../agent-session-attachments/agent-session-attachment-references'
import type Database from '../../sqlite/sync-database'
import {
  applyPRWatchStorage,
  type PRWatchEffect,
  type PRWatchEffectValues
} from '../../github/pr-watch/pr-watch-storage'
import type {
  RewindCheckpointEffect,
  RewindCheckpointEffectValues
} from '../checkpoints/rewind-checkpoint-schema'
import { applyRewindCheckpointStorage } from '../checkpoints/rewind-checkpoint-sqlite'
import type { AgentSessionStoreRowWrites } from './writing/journal-writer-store-row-changes'
import type { AgentSessionStoreMutation } from '../../runtime/agent-session/records/agent-session-store-mutation'
import type { AgentSessionRuntimeFacts } from '../../runtime/agent-session/records/agent-session-runtime-attribution'
import { applyJournalWriterStoreEffect } from './writing/journal-writer-store-effect'
import {
  claimAgentSessionAttachmentsInTransaction,
  finishUploadSweep,
  markUnclaimedUploadForSweep,
  pruneAgentSessionAttachmentClaims,
  type AgentSessionAttachmentClaim
} from '../agent-session-attachments/agent-session-attachment-claims'
import type {
  CommandReceipt,
  CommandReceiptResult,
  CommandReceiptScope
} from './writing/command-receipt-schema'
import { promptAnswerReceipt, promptRowAnswer } from './writing/command-receipt-prompt-answer'
import { insertCommandReceiptIfAbsent } from './writing/command-receipt-table'
import { CommandReceiptExistsError } from './writing/command-receipt-transaction'
import type { JournalRow } from './durable-rows/journal-row-schema'
import type { AgentSessionPromptResult } from '#shared/agent-session/agent-session-wire'

export type JournalWriterCoordinate = {
  kind: JournalRow['kind']
  epoch: string
  seq: number
  promptAnswer?: AgentSessionPromptResult
  planApprovalMode?: 'default' | 'plan'
}

export type JournalWriterEffect =
  | { kind: 'pr-watch'; operation: PRWatchEffect }
  | { kind: 'rewind-checkpoints'; operation: RewindCheckpointEffect }
  | {
      kind: 'store'
      mutation: {
        input: AgentSessionStoreMutation
        at?: number
        runtime?: AgentSessionRuntimeFacts
      }
    }
  | {
      kind: 'receipt'
      scope: CommandReceiptScope
      receipt: CommandReceipt
      /** Derive an accepted answer from the row assigned inside this transaction. */
      row?: JournalReceiptRowBinding
    }
  | { kind: 'claim'; claim: Omit<AgentSessionAttachmentClaim, 'stateDirectory'>; holdId?: string }
  | { kind: 'settle-claim'; holdId: string; admitted: boolean }
  | { kind: 'queue-delete'; sessionId: string; messageIds: readonly string[] }
  | {
      kind: 'sweep'
      operation:
        | { kind: 'legacy-custody-gate' }
        | { kind: 'legacy-custody-end'; unknown: boolean }
        | { kind: 'candidate'; uploadId: string; now: number; mark: boolean }
        | { kind: 'resume'; uploadId: string }
        | { kind: 'finish'; uploadId: string }
        | { kind: 'prune'; pairs: readonly { uploadId: string; sessionId: string }[] }
    }

export type JournalReceiptRowBinding = {
  at: 'first' | 'last'
  /** Kinds the row may have; any other row, or none, fails the command unless `absent` answers. */
  kinds?: readonly JournalRow['kind'][]
  answer: 'journal-row' | 'prompt-answer' | CommandReceiptResult
  absent?: CommandReceiptResult
}

export type JournalWriterEffectResult =
  | { prWatch: PRWatchEffectValues[PRWatchEffect['kind']] }
  | { rewindCheckpoints: RewindCheckpointEffectValues[RewindCheckpointEffect['kind']] }
  | { referenced: Set<string>; inserted: string[] }
  | { receipt: CommandReceipt; row: JournalRow['kind'] | null }
  | boolean
  | number
  | JournalUploadCustody
  | null
  | JournalWriterStoreResult

export type JournalWriterStoreResult = {
  kind: 'store'
  disposition: 'applied' | 'noop'
  writes: AgentSessionStoreRowWrites
  value?: unknown
}

/** Host-computed values still recheck uniqueness and sweep authority on the sole connection. */
export function applyJournalWriterEffect(
  db: Database.Database,
  stateDirectory: string,
  effect: JournalWriterEffect,
  rows: readonly (JournalRow | JournalWriterCoordinate)[] = [],
  custody?: JournalLegacyCustody
): JournalWriterEffectResult {
  switch (effect.kind) {
    case 'pr-watch':
      return { prWatch: applyPRWatchStorage(db, effect.operation) }
    case 'rewind-checkpoints':
      return { rewindCheckpoints: applyRewindCheckpointStorage(db, effect.operation) }
    case 'store':
      return applyJournalWriterStoreEffect(db, effect, rows)
    case 'receipt': {
      const row = effect.row && (effect.row.at === 'first' ? rows[0] : rows.at(-1))
      const receipt = effect.row ? boundReceipt(effect.receipt, effect.row, row) : effect.receipt
      const result = insertCommandReceiptIfAbsent(db, effect.scope, receipt)
      if (!result.inserted) {
        throw new CommandReceiptExistsError(result)
      }
      return { receipt, row: row?.kind ?? null }
    }
    case 'claim': {
      const claim = { ...effect.claim, stateDirectory }
      return effect.holdId
        ? holdAttachmentClaim(db, claim, effect.holdId)
        : claimAgentSessionAttachmentsInTransaction(db, claim)
    }
    case 'settle-claim':
      settleAttachmentClaim(db, effect.holdId, effect.admitted)
      return null
    case 'queue-delete': {
      const remove = db.prepare('DELETE FROM queued_messages WHERE session_id=? AND message_id=?')
      for (const messageId of effect.messageIds) {
        remove.run(effect.sessionId, messageId)
      }
      return null
    }
    case 'sweep': {
      const operation = effect.operation
      if (operation.kind === 'legacy-custody-gate') {
        return custody?.startPass() ?? false
      }
      if (operation.kind === 'legacy-custody-end') {
        custody?.endPass(operation.unknown)
        return null
      }
      if (operation.kind === 'finish') {
        finishUploadSweep(db, operation.uploadId)
        return null
      }
      if (!custody) {
        return 'unknown'
      }
      if (operation.kind === 'candidate' || operation.kind === 'resume') {
        const { uploadId } = operation
        try {
          if (
            db
              .prepare('SELECT 1 FROM agent_session_attachment_claims WHERE upload_id = ? LIMIT 1')
              .get(uploadId) !== undefined
          ) {
            return 'protected'
          }
        } catch {
          custody.endPass(true)
          return 'unknown'
        }
        const legacy = custody.lookup(uploadId)
        if (legacy !== 'unclaimed') {
          return legacy
        }
        if (operation.kind === 'candidate' && operation.mark) {
          try {
            return markUnclaimedUploadForSweep(db, uploadId, operation.now)
              ? 'unclaimed'
              : 'protected'
          } catch {
            custody.endPass(true)
            return 'unknown'
          }
        }
        return 'unclaimed'
      }
      if (!custody.known()) {
        return 'unknown'
      }
      const held = db.prepare('SELECT 1 FROM agent_session_records WHERE session_id=?')
      const failed = db.prepare('SELECT 1 FROM agent_session_store_meta WHERE key=?')
      let originalPresent: boolean | undefined
      const hasOriginal = () =>
        (originalPresent ??=
          captureJournalLegacySourceReceipt(journalDatabasePath(stateDirectory)).disposition !==
          'no-source-at-initialization')
      return pruneAgentSessionAttachmentClaims(db, {
        root: agentSessionAttachmentStoreRoot(stateDirectory),
        recordedSessionIds: {
          has: (sessionId) =>
            journalForkAttachmentHeld(db, sessionId) ||
            Boolean(held.get(sessionId)) ||
            (Boolean(failed.get(journalLegacyFailureKey(sessionId))) && hasOriginal())
        },
        pairs: operation.pairs,
        sourceCustody: (uploadId, sessionId) => custody.lookup(uploadId.toLowerCase(), sessionId)
      })
    }
  }
}

function boundReceipt(
  receipt: CommandReceipt,
  binding: JournalReceiptRowBinding,
  row: JournalRow | JournalWriterCoordinate | undefined
): CommandReceipt {
  if (receipt.status !== 'accepted') {
    throw new Error('only an accepted receipt binds its row')
  }
  if (typeof binding.answer === 'object') {
    return { ...receipt, result: binding.answer }
  }
  if (!row || (binding.kinds && !binding.kinds.includes(row.kind))) {
    if (binding.absent) {
      return { ...receipt, result: binding.absent }
    }
    throw new Error(`an accepted command requires its ${binding.kinds?.join(' or ') ?? ''} row`)
  }
  return {
    ...receipt,
    result:
      binding.answer === 'prompt-answer'
        ? promptAnswerReceipt(
            'promptAnswer' in row && row.promptAnswer
              ? row.promptAnswer
              : promptRowAnswer('v' in row ? row : undefined)
          )
        : { kind: 'journal-row', epoch: row.epoch, sequence: row.seq }
  }
}
