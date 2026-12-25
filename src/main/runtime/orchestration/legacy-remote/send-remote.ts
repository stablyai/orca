import {
  BOT_HANDOFF_LAUNCH_RELAY_REFUSAL,
  hasBotHandoffLaunchOptions
} from '#shared/orchestration/bot-handoff-launch-options'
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

type SendParamsInput = z.infer<typeof SendParams>

type RemoteAttachment = {
  dispatch_id: string
  home_run_id: string
  state: WorkerDispatchState
  protocol_version: number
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
  if (hasBotHandoffLaunchOptions(params)) {
    throw new OrchestrationError('capability_unsupported', BOT_HANDOFF_LAUNCH_RELAY_REFUSAL, {
      effectsApplied: false
    })
  }
  rejectFederatedExplicitTarget(params, remoteAttachment.home_run_id)
  assertWorkerCanReport({
    dispatchId: remoteAttachment.dispatch_id,
    from,
    workerState: remoteAttachment.state,
    processCurrent: db.remoteAuthority.isRemoteAttachmentProcessCurrent({
      dispatchId: remoteAttachment.dispatch_id,
      paneKey: senderPaneKey,
      processIncarnation: args.processIncarnation ?? null
    })
  })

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

  const supportsLifecycleSettlement =
    remoteAttachment.protocol_version >=
    ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
  const relay = db.relayQueue.enqueueFederationRelay({
    dispatchId: remoteAttachment.dispatch_id,
    direction: 'to_home',
    kind: type,
    payload: JSON.stringify({
      from,
      subject: params.subject,
      body: params.body ?? '',
      type,
      priority: params.priority ?? 'normal',
      threadId: params.threadId ?? null,
      ...(args.replyTo ? { replyTo: args.replyTo } : {}),
      payload: bindCoordinatorMutationPayload(type, params.payload, remoteAttachment.dispatch_id)
    }),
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
      destination: 'run_home' as const,
      accepted: true as const
    },
    ...(lifecycle ? { lifecycle } : {}),
    ...(lifecycle && lifecycle.action !== 'rejected' ? { next: WORKER_DONE_RECORDED_NEXT } : {})
  }
}
