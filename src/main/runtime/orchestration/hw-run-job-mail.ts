import { createHash, randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../orca-runtime'
import {
  fencedDispatchRecipientKey,
  getFencedDispatchMailReplay,
  markFencedDispatchMailHandedToTerminal
} from './db/messages/fenced-dispatch-mail'
import type { OrchestrationDb } from './db/orchestration-db'
import { createRuntimeFencedMailboxBackend } from './fenced-mailbox-runtime'
import type { HwRunPrincipal, HwRunReceipt } from './hw-run-admission'
import type { HwRunJournalAccess } from './hw-run-storage-protocol'
import { requireHwRunWorker } from './hw-run-job-reader'

export function createHwRunJobMail(runtime: OrcaRuntimeService) {
  const backend = createRuntimeFencedMailboxBackend(runtime)

  /** Fenced mail has no pointer lane; the daemon types it into the worker it was fenced to. */
  function deliverToWorker(
    db: OrchestrationDb,
    receipt: HwRunReceipt,
    messageId: string,
    body: string
  ) {
    // Mail stays queued either way, so a failed write never fails the send.
    try {
      const handle = requireHwRunWorker(db, receipt).dispatch.assignee_handle
      if (!handle) {
        return
      }
      void runtime
        .sendTerminalAgentPrompt(
          handle,
          `\nProtected message from Alfredo (act on it; answer it in your report):\n${body}\n`,
          {
            inputKind: 'driving',
            // Both fields enable queued acceptance while the worker is mid-turn.
            acceptQueued: true,
            requestId: randomUUID(),
            observationTimeoutMs: 0
          }
        )
        .then((sent) => {
          if (sent.accepted) {
            markFencedDispatchMailHandedToTerminal(db, messageId)
          }
        })
        .catch((error: unknown) => console.warn('[hw-run] protected message not delivered', error))
    } catch (error) {
      console.warn('[hw-run] protected message not delivered', error)
    }
  }
  function currentRecipient(db: OrchestrationDb, receipt: HwRunReceipt) {
    const { dispatch, worker } = requireHwRunWorker(db, receipt)
    const resource = db.getWorkerTerminalResourceByOwner(receipt.dispatchId)
    if (
      !dispatch.assignee_handle ||
      worker.agent_terminal_handle !== dispatch.assignee_handle ||
      resource?.origin_dispatch_id !== receipt.dispatchId ||
      resource.ownership_state !== 'owned' ||
      resource.process_incarnation !== dispatch.process_incarnation
    ) {
      return undefined
    }
    return backend.currentRecipient({ ...receipt, handle: dispatch.assignee_handle })
  }

  return {
    capture(db: OrchestrationDb, receipt: HwRunReceipt) {
      const current = currentRecipient(db, receipt)
      return current && fencedDispatchRecipientKey(current)
    },
    async send(
      db: OrchestrationDb,
      request: {
        actor: HwRunPrincipal
        jobId: string
        receipt: HwRunReceipt
        requestKey: string
        message: string
      },
      journal: Pick<HwRunJournalAccess, 'recipientKey' | 'bindRecipient'>,
      checkAdmission: () => Promise<void>
    ): Promise<Record<string, string>> {
      const actor = { ...request.actor, label: 'Alfredo' }
      const operationId = createHash('sha256')
        .update(
          JSON.stringify([
            'hw-run-mail-v1',
            actor.issuer,
            actor.subject,
            request.jobId,
            request.requestKey
          ])
        )
        .digest('hex')
      const body = request.message
      const boundKey = await journal.recipientKey(request.jobId)
      if (boundKey) {
        await checkAdmission()
        const prior = getFencedDispatchMailReplay(db, {
          operationId,
          actor,
          recipientKey: boundKey,
          body
        })
        if (prior) {
          return { state: 'queued', message_id: prior }
        }
      }
      // A receipt-bound job may bind before its terminal exists: adopt the current target then.
      const recipient = currentRecipient(db, request.receipt)
      if (!recipient) {
        return { state: 'target_changed' }
      }
      const key = fencedDispatchRecipientKey(recipient)
      if (boundKey ? key !== boundKey : !(await journal.bindRecipient(request.jobId, key))) {
        return { state: 'target_changed' }
      }
      await checkAdmission()
      const prior = getFencedDispatchMailReplay(db, { operationId, actor, recipientKey: key, body })
      if (prior) {
        return { state: 'queued', message_id: prior }
      }
      const fresh = currentRecipient(db, request.receipt)
      if (!fresh || fencedDispatchRecipientKey(fresh) !== key) {
        return { state: 'target_changed' }
      }
      const result = backend.enqueue({ operationId, actor, recipient: fresh, body })
      if (result.state !== 'queued') {
        return { state: result.state }
      }
      if (!result.replayed) {
        deliverToWorker(db, request.receipt, result.messageId, body)
      }
      return { state: 'queued', message_id: result.messageId }
    }
  }
}
