import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { reconcileLocalWorkerDoneMessage } from '../lifecycle/lifecycle-reconciliation'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

function digest(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex')
}

// A preview, an idle window or a different Attempt's answer cannot settle a worker.
export async function reportGeminiAppResult(
  db: OrchestrationDb,
  session: string,
  dispatch: DispatchContextRow,
  turn: string,
  current: () => boolean,
  notify: WorkerTurnStopReportDeps['notify']
): Promise<void> {
  const key = digest('worker', dispatch.run_id, dispatch.task_id)
  const path = join(getProfileUserDataPath(), 'gemini-app', `${key}.json`)
  const record: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (
    !record ||
    typeof record !== 'object' ||
    !('attempt' in record && record.attempt === digest(dispatch.id)) ||
    !('session' in record && record.session === digest(session)) ||
    !('turn' in record && record.turn === digest(turn)) ||
    !('phase' in record && record.phase === 'complete') ||
    !('reply' in record && typeof record.reply === 'string' && record.reply.trim()) ||
    record.reply.length > 64000 ||
    !current()
  ) {
    return
  }
  const body = record.reply
  const id = `gemini-app:${dispatch.id}`
  const mailbox = db.messages.commitWorkerDoneMessageMutation(() => {
    const active = chatWorkerDispatches(session, db)
    if (
      active.length !== 1 ||
      active[0].dispatch.id !== dispatch.id ||
      db.inbox.getMessageById(id)
    ) {
      return null
    }
    const to = dispatchReportMailbox(db, dispatch)
    const message = db.messages.insertMessage({
      id,
      from: active[0].from,
      senderPaneKey: active[0].paneKey,
      to,
      subject: 'Gemini App Tasks',
      body,
      type: 'worker_done',
      runId: dispatch.run_id,
      senderDispatchId: dispatch.id,
      payload: JSON.stringify({
        dispatchId: dispatch.id,
        taskId: dispatch.task_id,
        outcome: 'succeeded'
      })
    })
    if (reconcileLocalWorkerDoneMessage(db, message).action !== 'completed') {
      throw new Error('Gemini App worker is no longer current.')
    }
    return to
  })
  if (mailbox) {
    notify(mailbox, 'worker_done', id)
  }
}
