import type { MessageType, WorkerDispatchState } from '../db/orchestration-records'
import type { OrchestrationDb } from '../db/orchestration-db'

import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { waitForFederatedLifecycleSettlement } from './federation-lifecycle-settlement'
import { bindCoordinatorMutationPayload } from '../workers/reports/dispatch-message-binding'
import { ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { z } from 'zod'
import { parseRemoteWorkerPayload } from '../../rpc/methods/orchestration/messaging/message-payload'
import type { SendParams } from '../../rpc/methods/orchestration/messaging/send-params'
import { rejectFederatedExplicitTarget } from '../../rpc/methods/orchestration/routing'
import { WORKER_DONE_RECORDED_NEXT } from '../../rpc/methods/orchestration/receipt-next'
import { assertWorkerCanReport } from '../workers/reports/worker-report-admission'
import {
  fitReadOnlyVerificationToRelayBudget,
  parseRemoteAttachmentReadOnlyBaseline,
  verifyWorktreeReadOnlyOnDone,
  withWorkerDoneReadOnlyVerification
} from '../workers/readonly/worker-readonly-git-snapshot'

type SendParamsInput = z.infer<typeof SendParams>

type RemoteAttachment = {
  dispatch_id: string
  home_run_id: string
  state: WorkerDispatchState
  protocol_version: number
  worktree_id?: string | null
  readonly?: number
  readonly_baseline?: string | null
}

export async function sendRemoteMessage(args: {
  params: SendParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  from: string
  senderPaneKey: string
  remoteAttachment: RemoteAttachment
  processIncarnation?: string | null
  signal?: AbortSignal
  /** A reply's answered message, which its Run home records. */
  replyTo?: string
}) {
  const { params, runtime, db, from, senderPaneKey, remoteAttachment } = args
  rejectFederatedExplicitTarget(params, remoteAttachment.home_run_id)
  const assertCanReport = (workerState: WorkerDispatchState) =>
    assertWorkerCanReport({
      dispatchId: remoteAttachment.dispatch_id,
      from,
      workerState,
      processCurrent: db.isRemoteAttachmentProcessCurrent({
        dispatchId: remoteAttachment.dispatch_id,
        paneKey: senderPaneKey,
        processIncarnation: args.processIncarnation ?? null
      })
    })
  assertCanReport(remoteAttachment.state)

  const type = (params.type ?? 'status') as MessageType
  const payload = parseRemoteWorkerPayload(params.payload)
  if (
    typeof payload.dispatchId === 'string' &&
    payload.dispatchId !== remoteAttachment.dispatch_id
  ) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${payload.dispatchId} is not the active remote Dispatch for this pane.`
    )
  }
  const outcome =
    type === 'worker_done' && (payload.outcome === 'succeeded' || payload.outcome === 'failed')
      ? payload.outcome
      : undefined
  if (type === 'worker_done' && !outcome) {
    throw new OrchestrationError(
      'invalid_argument',
      'Remote worker_done requires outcome=succeeded|failed.'
    )
  }

  const isSharedWorktree = () =>
    Boolean(
      remoteAttachment.worktree_id &&
      db.hasConcurrentWorkerInWorktree(remoteAttachment.worktree_id, remoteAttachment.dispatch_id)
    )
  const readonlyVerification =
    type === 'worker_done' && remoteAttachment.readonly === 1
      ? await verifyWorktreeReadOnlyOnDone({
          runtime,
          worktreeId: remoteAttachment.worktree_id,
          baseline: parseRemoteAttachmentReadOnlyBaseline(remoteAttachment.readonly_baseline),
          sessionPolicy: 'unavailable',
          sharedAtDone: isSharedWorktree(),
          isSharedAfterCapture: isSharedWorktree
        })
      : undefined
  // Re-check fresh attachment state & process currency after async Git verification before enqueueing.
  if (readonlyVerification) {
    const freshAttachment = db.getRemoteDispatchAttachment(remoteAttachment.dispatch_id)
    if (!freshAttachment) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Remote Dispatch ${remoteAttachment.dispatch_id} is no longer active.`
      )
    }
    assertCanReport(freshAttachment.state)
  }
  const buildRelayEnvelope = (verification: typeof readonlyVerification) => {
    const verifiedPayload =
      type === 'worker_done'
        ? withWorkerDoneReadOnlyVerification(params.payload, verification)
        : params.payload
    return JSON.stringify({
      from,
      subject: params.subject,
      body: params.body ?? '',
      type,
      priority: params.priority ?? 'normal',
      threadId: params.threadId ?? null,
      ...(args.replyTo ? { replyTo: args.replyTo } : {}),
      payload: bindCoordinatorMutationPayload(type, verifiedPayload, remoteAttachment.dispatch_id)
    })
  }
  const fittedVerification = readonlyVerification
    ? fitReadOnlyVerificationToRelayBudget(readonlyVerification, buildRelayEnvelope)
    : undefined

  const supportsLifecycleSettlement =
    remoteAttachment.protocol_version >=
    ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
  const relay = db.enqueueFederationRelay({
    dispatchId: remoteAttachment.dispatch_id,
    direction: 'to_home',
    kind: type,
    payload: buildRelayEnvelope(fittedVerification),
    ...(!supportsLifecycleSettlement && outcome ? { settleRemoteOutcome: outcome } : {})
  })
  const lifecycle =
    outcome && supportsLifecycleSettlement
      ? await waitForFederatedLifecycleSettlement(runtime, relay.dispatch_id, relay.sequence, {
          timeoutMs: 30_000,
          signal: args.signal
        })
      : outcome
        ? {
            action: outcome === 'succeeded' ? ('completed' as const) : ('failed' as const),
            authority: 'worker_server_legacy' as const
          }
        : undefined
  if (outcome && supportsLifecycleSettlement && !lifecycle) {
    throw new OrchestrationError(
      'operation_unknown',
      'worker_done was queued, but the Run-home runtime did not confirm settlement. Verify the Task and Dispatch before retrying.'
    )
  }
  return {
    relay: {
      messageId: relay.message_id,
      sequence: relay.sequence,
      dispatchId: relay.dispatch_id,
      destination: 'run_home',
      accepted: true
    },
    ...(lifecycle ? { lifecycle } : {}),
    ...(fittedVerification ? { readonlyVerification: fittedVerification } : {}),
    ...(lifecycle && lifecycle.action !== 'rejected' ? { next: WORKER_DONE_RECORDED_NEXT } : {})
  }
}
