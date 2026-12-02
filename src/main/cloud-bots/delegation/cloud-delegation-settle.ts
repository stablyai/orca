// Settle once (DESIGN 4.4.7): in one local transaction the Task takes the attempt's result and the
// worker_done mail is filed under an id derived from the attempt. A replayed result finds the mail
// already there and only owes the ack; the ack itself (consume) is sent after the commit.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MessageType } from '../../runtime/orchestration/db/orchestration-records'
import { runLifecycleWriteTransaction } from '../../runtime/orchestration/db/lifecycle-write-transaction-runner'
import {
  getRemoteDispatch,
  recordRemoteDispatchState
} from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import type { DelegationAttempt } from '../../../shared/cloud-bots/bot-delegation-wire'
import { dispatchStateForAttempt, getCloudDelegation } from './cloud-delegation-records'
import { delegationMailId } from './cloud-delegation-ids'
import { isTerminalAttemptState } from './cloud-delegation-phase'

export type CloudDelegationSettlement =
  | { kind: 'settled'; mail?: { to: string; type: MessageType } }
  /** Already settled here (a replay): only the ack is owed. */
  | { kind: 'replay' }
  | { kind: 'not_terminal' }

export function settleCloudDelegation(
  db: OrchestrationDb,
  dispatchId: string,
  attempt: DelegationAttempt
): CloudDelegationSettlement {
  if (!isTerminalAttemptState(attempt.state)) {
    return { kind: 'not_terminal' }
  }
  return runLifecycleWriteTransaction(db.db, 'settle_cloud_delegation', () => {
    const row = getCloudDelegation(db, dispatchId)
    if (!row || row.state === 'settled') {
      return { kind: 'replay' }
    }
    const mailId = delegationMailId(row.attempt_id)
    let mail: { to: string; type: MessageType } | undefined
    const record = getRemoteDispatch(db, dispatchId)
    if (record) {
      recordRemoteDispatchState(db, dispatchId, {
        ...dispatchStateForAttempt(attempt.state),
        last_failure: attempt.failure
          ? `${attempt.failure.code}: ${attempt.failure.message}`
          : null,
        agent: null
      })
    }
    const run = db.getRun(row.run_id)
    // A reset Run (or a Task gone with it) receives nothing; the attempt is still acked.
    const current =
      run?.consumer_generation === row.consumer_generation && db.getTask(row.task_id) !== undefined
    if (current && record && !db.getMessageById(mailId)) {
      const outcome = attempt.state === 'succeeded' ? 'succeeded' : 'failed'
      if (!record.task_settled_here) {
        db.settleRemoteAttemptResult({
          taskId: row.task_id,
          dispatchId,
          outcome,
          result: resultText(attempt),
          correctedUnobservedPrompt: false
        })
      }
      // A stop asked for here already told the coordinator; its cancellation adds nothing.
      if (!(attempt.state === 'cancelled' && record.task_settled_here)) {
        const to = `run:${row.run_id}`
        db.insertMessage({
          id: mailId,
          from: `dispatch:${dispatchId}`,
          to,
          subject: mailSubject(attempt),
          body: mailBody(attempt),
          type: 'worker_done',
          runId: row.run_id
        })
        mail = { to, type: 'worker_done' }
      }
    }
    db.db
      .prepare(
        `UPDATE cloud_delegations SET state = 'settled', consume_owed = 1, attempt_state = ?,
           last_attempt = ?, cancel_owed = 0, retries = 0, retry_at = NULL, last_error = NULL,
           updated_at = datetime('now')
         WHERE dispatch_id = ?`
      )
      .run(attempt.state, JSON.stringify(attempt), dispatchId)
    return { kind: 'settled', ...(mail ? { mail } : {}) }
  })
}

function resultText(attempt: DelegationAttempt): string {
  if (attempt.state !== 'succeeded') {
    return attempt.failure
      ? `Orca Cloud worker ${attempt.state}: ${attempt.failure.code}: ${attempt.failure.message}`
      : `Orca Cloud worker ${attempt.state}.`
  }
  const result = attempt.result
  return [
    result?.summary,
    result?.commitSha
      ? `Commit ${result.commitSha}${result.workRef ? ` on ${result.workRef}` : ''}.`
      : undefined
  ]
    .filter(Boolean)
    .join('\n')
}

function mailSubject(attempt: DelegationAttempt): string {
  if (attempt.state === 'succeeded') {
    const summary = attempt.result?.summary?.split('\n')[0]?.trim()
    return `Orca Cloud worker done${summary ? `: ${summary.slice(0, 160)}` : ''}`
  }
  return `Orca Cloud worker ${attempt.state}${attempt.failure ? `: ${attempt.failure.code}` : ''}`
}

function mailBody(attempt: DelegationAttempt): string {
  const result = attempt.result
  const lines = [`Attempt ${attempt.attemptId} ${attempt.state} in Orca Cloud.`]
  if (result) {
    lines.push(`Outcome: ${result.outcome}.`)
    if (result.commitSha) {
      lines.push(
        result.workRef
          ? `Commit ${result.commitSha} was pushed to ${result.workRef}. Fetch it with: git fetch origin ${result.workRef}`
          : `Commit ${result.commitSha}.`
      )
    }
    if (result.tests) {
      lines.push(
        `Tests ${result.tests.passed ? 'passed' : 'failed'}${result.tests.command ? ` (${result.tests.command})` : ''}.`
      )
    }
    if (result.summary) {
      lines.push('', result.summary)
    }
  }
  if (attempt.failure) {
    lines.push(`${attempt.failure.code}: ${attempt.failure.message}`)
  }
  return lines.join('\n')
}
