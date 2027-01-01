import type { z } from 'zod'
import { ORCHESTRATION_SEND_HANDOVER_TYPE } from '#shared/rpc-contract/orchestration/orchestration-params'
import type { RpcContext } from '../../../core'
import { peerQuestionNotice } from './receive-peer-question-notice'
import { handBackReplayTargets } from '../../../../orchestration/db/messages/helper-mailbox-hand-back'
import {
  readHandoverItemRecovery,
  readMutationReplayNudge,
  readWorkerDoneReplayNudge,
  stripMutationReplayNudge
} from '../../../orchestration/mutations/orchestration-mutation-receipt'
import { replayMutationNudge } from './mutation-replay-nudge'
import type { SendParams } from './send-params'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'
import { resumeSentSessionRequest } from './sent-session-request-recovery'
import { notifyPendingInterruptMail } from './worker-turn-interrupt'

/** An accepted send's replay redelivers its nudge and follow-through; undefined when it carries none. */
export function replayAcceptedSend(
  params: z.infer<typeof SendParams>,
  context: RpcContext
): { receipt: unknown } | undefined {
  const { runtime, replayedMutationReceipt, orchestrationMutation } = context
  if (params.type === ORCHESTRATION_SEND_HANDOVER_TYPE && replayedMutationReceipt !== undefined) {
    if (readHandoverItemRecovery(replayedMutationReceipt)) {
      return undefined
    }
    return { receipt: stripMutationReplayNudge(replayedMutationReceipt) }
  }
  const legacyReplayNudge = readWorkerDoneReplayNudge(
    'orchestration.send',
    params,
    replayedMutationReceipt
  )
  const replayNudge =
    readMutationReplayNudge(replayedMutationReceipt) ??
    (legacyReplayNudge ? { kind: 'messages' as const, targets: [legacyReplayNudge] } : undefined)
  if (!replayNudge) {
    return undefined
  }
  const receipt = stripMutationReplayNudge(replayedMutationReceipt)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const notice = peerQuestionNotice(params, context)
  if (notice) {
    const dispatch = db.dispatches.getDispatchContextById(notice.dispatchId)
    const active = dispatch?.status === 'pending' || dispatch?.status === 'dispatched'
    if (!active && db.questions.getQuestionRaw(notice.questionId)?.status !== 'pending') {
      return { receipt }
    }
  }
  const recovery =
    replayNudge.kind === 'messages' && (params.type === 'question' || params.type === 'handoff')
      ? resumeSentSessionRequest(db, orchestrationMutation)
      : undefined
  const notify = () => replayMutationNudge(runtime, replayNudge)
  if (recovery) {
    if (!params.interrupt || !notifyPendingInterruptMail(recovery.messageId)) {
      recovery.notify(notify)
    }
  } else {
    notify()
  }
  const settled =
    params.type === 'worker_done' ? settledDispatchId(replayedMutationReceipt) : undefined
  // Why: derived, since the executor's receipt rewrites drop stored hand-back targets.
  for (const target of settled ? handBackReplayTargets(db, settled) : []) {
    runtime.parts.mail.notifyMessageArrived(target.to, target.type)
  }
  followThroughWorkerReport(runtime, db, settled)
  return { receipt: recovery ? recovery.finish(receipt) : receipt }
}
