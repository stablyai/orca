import { hasRunBindingKey, runCoordinatorKey } from '../../addressing/orchestration-caller-identity'
import { OrchestrationStore } from '../orchestration-store'
import type { MessageDeliveryContract, MessageRow, QuestionRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { exposeQuestionTimestamps } from '../utc-timestamp'
import { legacyMessageMatchesQuestion } from '../legacy-question-identity'
import type { OrchestrationDb } from '../orchestration-db'

function findLegacyQuestionsBySemanticIdentityInternal(
  db: OrchestrationDb,
  params: {
    principalId: string
    question: string
    options?: string[]
    recipientHandle: string
  },
  status?: 'pending'
): {
  question: QuestionRow
  message: MessageRow
  answerAcknowledged: boolean
  claimedByOperation: boolean
}[] {
  const principal = db.legacyWorkerCompletions.requireCommittedLegacyPrincipal(
    params.principalId,
    'worker'
  )
  const runAddress = `run:${principal.run_id}`
  const statusClause = status === 'pending' ? ` AND q.status = 'pending'` : ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite SELECT returns QuestionRow columns plus source_message_id and claimed_by_operation.
  const rows = db.db
    .prepare(
      `SELECT q.*, m.id AS source_message_id,
              EXISTS(
                SELECT 1 FROM legacy_operation_receipts lor
                WHERE lor.principal_id = ? AND lor.method = 'orchestration.ask'
                  AND lor.effect_id = q.message_id
              ) AS claimed_by_operation
       FROM question_threads q
       INNER JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ? AND q.dispatch_id = ?${statusClause}
         AND (
           (m.delivery_contract = 'legacy_direct' AND m.to_handle = ?) OR
           (m.delivery_contract = 'current_delivery' AND m.to_handle = ?)
         )
       ORDER BY m.sequence
       LIMIT 501`
    )
    .all(
      principal.id,
      principal.run_id,
      principal.dispatch_id,
      params.recipientHandle,
      runAddress
    ) as (QuestionRow & {
    source_message_id: string
    claimed_by_operation: number
  })[]
  if (rows.length > 500) {
    throw new OrchestrationError(
      'operation_unknown',
      'Legacy ask identity is too ambiguous to reconstruct safely.'
    )
  }
  return rows
    .filter((row) => {
      const message = db.inbox.getMessageById(row.source_message_id)
      return Boolean(
        message &&
        legacyMessageMatchesQuestion(message, params.question, params.options ?? [], [
          params.recipientHandle,
          runAddress
        ])
      )
    })
    .map((row) => ({
      question: exposeQuestionTimestamps(row),
      message: db.inbox.getMessageById(row.message_id)!,
      claimedByOperation: row.claimed_by_operation === 1,
      answerAcknowledged: row.answer_message_id
        ? Boolean(
            db.db
              .prepare(
                `SELECT 1 FROM legacy_mail_receipts
                 WHERE principal_id = ? AND message_id = ?
                   AND acknowledged_at IS NOT NULL`
              )
              .get(principal.id, row.answer_message_id)
          )
        : false
    }))
}

export class LegacyQuestionStore extends OrchestrationStore {
  findPendingLegacyQuestions(params: {
    principalId: string
    question: string
    options?: string[]
    recipientHandle: string
  }): { question: QuestionRow; message: MessageRow }[] {
    return findLegacyQuestionsBySemanticIdentityInternal(this.orchestration, params, 'pending').map(
      ({ question, message }) => ({ question, message })
    )
  }

  findLegacyQuestionsBySemanticIdentity(params: {
    principalId: string
    question: string
    options?: string[]
    recipientHandle: string
  }): {
    question: QuestionRow
    message: MessageRow
    answerAcknowledged: boolean
    claimedByOperation: boolean
  }[] {
    return findLegacyQuestionsBySemanticIdentityInternal(this.orchestration, params)
  }

  resolveLegacyWorkerCoordinatorDelivery(
    runId: string,
    retainedCoordinatorHandle: string
  ): { to: string; contract: MessageDeliveryContract } {
    const run = this.orchestration.runs.getRunRaw(runId)
    const principal = this.orchestration.legacyPrincipals.getLegacyCoordinatorPrincipal(runId)
    // Unknown Runs are undefined, not null; neither proves takeover.
    const takenOver =
      run !== undefined &&
      (run.consumer_generation > 0 || hasRunBindingKey(runCoordinatorKey(run))) &&
      principal?.status !== 'committed'
    return takenOver
      ? { to: `run:${runId}`, contract: 'current_delivery' }
      : { to: retainedCoordinatorHandle, contract: 'legacy_direct' }
  }
}
