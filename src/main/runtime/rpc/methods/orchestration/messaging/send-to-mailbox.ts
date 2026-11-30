import type { WorkerInterruptReceipt } from '../../../../../../shared/orchestration/workers/worker-interrupt-send'
import { sendPointToPointMessage } from './send-point-to-point'
import { sendWithWorkerInterrupt } from './worker-turn-interrupt'
import { withDeliveryHoldWarning } from './send-delivery-hold'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'

export async function sendToMailbox(
  args: Omit<Parameters<typeof sendPointToPointMessage>[0], 'deferNudge'> & {
    addressedDispatchId: string | undefined
    isFederated: boolean
    signal?: AbortSignal
    rewriteReceipt?: <T extends object>(receipt: T) => T
  }
): Promise<unknown> {
  const {
    params,
    runtime,
    db,
    to: recipient,
    addressedDispatchId,
    isFederated,
    signal,
    revalidateLegacyCoordinator,
    withSendWarnings,
    rewriteReceipt
  } = args
  const messageType = params.type ?? 'status'
  const waitingForMail = () =>
    runtime.hasMessageWaiterFor(recipient, messageType, params.interrupt === true)
  let takenByWaiter = false
  const send = (
    interrupt?: WorkerInterruptReceipt,
    deferNudge?: (nudge: () => void) => void
  ): unknown => {
    // Before storing: a waiter the nudge resolves is gone by the time the receipt reads.
    takenByWaiter = waitingForMail()
    return sendPointToPointMessage({
      ...args,
      deferNudge: params.interrupt
        ? (nudge) => {
            const wake = () => {
              const observedOnly =
                runtime.hasMessageWaiterFor(recipient, messageType) && !waitingForMail()
              nudge()
              if (observedOnly) {
                runtime.deliverPendingMessagesForHandle(recipient)
              }
            }
            if (deferNudge) {
              deferNudge(wake)
            } else {
              wake()
            }
          }
        : deferNudge,
      withSendWarnings: (sent) => {
        const receipt = withSendWarnings(interrupt ? { ...sent, interrupt } : sent)
        return rewriteReceipt?.(receipt) ?? receipt
      }
    })
  }
  const sent =
    params.interrupt && addressedDispatchId
      ? await sendWithWorkerInterrupt(
          runtime,
          db,
          { dispatchId: addressedDispatchId, mailbox: recipient },
          signal,
          revalidateLegacyCoordinator,
          waitingForMail,
          send
        )
      : send()
  followThroughWorkerReport(
    runtime,
    db,
    params.type === 'worker_done' ? settledDispatchId(sent) : undefined
  )
  // Read only once the mail is stored: an await before it could let the worker settle and miss it.
  return isFederated || params.type === 'worker_done' || params.type === 'heartbeat'
    ? sent
    : withDeliveryHoldWarning(sent, runtime, db, recipient, takenByWaiter)
}
