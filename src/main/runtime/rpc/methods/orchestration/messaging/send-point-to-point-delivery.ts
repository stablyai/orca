import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { SentSessionRequestReceiptKey } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'
import { applyWorkerDoneReadOnlyVerification } from '../../../../orchestration/workers/readonly/worker-readonly-orchestration'
import type { SendParams } from './send-params'
import type { SendRecipientWarning } from './recipient-routing'
import type { CapturedSentSessionRequest } from './sent-session-request-journal'
import { sendPointToPointMessage } from './send-point-to-point'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'
import { withDeliveryHoldWarning } from './send-delivery-hold'

type SendParamsInput = z.infer<typeof SendParams>
type SendReceipt = <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }

export async function deliverPointToPointMessage(args: {
  params: SendParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  from: string
  to: string
  dispatchId: string | undefined
  messageRunId: string | undefined
  senderPaneKey: string | undefined
  legacyCoordinatorRunId: string | undefined
  resolveProcessIncarnation: () => string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  markWorkerDoneMutationEffectFree: (() => void) | undefined
  sentSessionRequest: CapturedSentSessionRequest | null
  mutationReceiptKey: SentSessionRequestReceiptKey | undefined
  federatedTarget: unknown
  withSendWarnings: SendReceipt
}): Promise<unknown> {
  const { runtime, db, to, dispatchId, federatedTarget } = args
  // Run async Layer 2 git verification before the synchronous worker_done settlement transaction.
  const sendParams = await applyWorkerDoneReadOnlyVerification(runtime, db, dispatchId, args.params)
  // Before storing, as arrival does: a waiter the nudge resolves is gone by the time the receipt reads.
  const takenByWaiter = runtime.hasMessageWaiterFor(to, sendParams.type ?? 'status')
  const { receipt: sent, finishPublication } = sendPointToPointMessage({
    params: sendParams,
    runtime,
    db,
    from: args.from,
    to,
    dispatchId,
    messageRunId: args.messageRunId,
    senderPaneKey: args.senderPaneKey,
    legacyCoordinatorRunId: args.legacyCoordinatorRunId,
    resolveProcessIncarnation: args.resolveProcessIncarnation,
    revalidateLegacyCoordinator: args.revalidateLegacyCoordinator,
    recordMutationReceipt: args.recordMutationReceipt,
    markWorkerDoneMutationEffectFree: args.markWorkerDoneMutationEffectFree,
    takenByWaiter,
    sentSessionRequest: federatedTarget ? null : args.sentSessionRequest,
    mutationReceiptKey: args.mutationReceiptKey,
    withSendWarnings: args.withSendWarnings
  })
  followThroughWorkerReport(
    runtime,
    db,
    sendParams.type === 'worker_done' ? settledDispatchId(sent) : undefined
  )
  // Read only once the mail is stored: an await before it could let the worker settle and miss it.
  const deliveryReceipt =
    federatedTarget || sendParams.type === 'worker_done' || sendParams.type === 'heartbeat'
      ? sent
      : withDeliveryHoldWarning(sent, runtime, db, to, takenByWaiter)
  return finishPublication ? finishPublication(deliveryReceipt) : deliveryReceipt
}
