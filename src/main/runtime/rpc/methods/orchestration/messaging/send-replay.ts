import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { handBackReplayTargets } from '../../../../orchestration/db/messages/helper-mailbox-hand-back'
import {
  readMutationReplayNudge,
  readWorkerDoneReplayNudge,
  stripMutationReplayNudge
} from '../../../orchestration/mutations/orchestration-mutation-receipt'
import { replayMutationNudge } from './mutation-replay-nudge'
import type { SendParams } from './send-params'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'
import { resumeSentSessionRequest } from './sent-session-request-recovery'
import { recipientInterruptOwnsNotification } from './worker-turn-interrupt'
import type { SentSessionRequestReceiptKey } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'

/** An accepted send's replay redelivers its nudge and follow-through; undefined when it carries none. */
export function replayAcceptedSend(
  runtime: OrcaRuntimeService,
  params: z.infer<typeof SendParams>,
  replayedMutationReceipt: unknown,
  mutationReceiptKey?: SentSessionRequestReceiptKey
): { receipt: unknown } | undefined {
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
  const db = runtime.getOrchestrationDb()
  const recovery =
    replayNudge.kind === 'messages' && (params.type === 'question' || params.type === 'handoff')
      ? resumeSentSessionRequest(db, mutationReceiptKey)
      : undefined
  const notify = () => replayMutationNudge(runtime, replayNudge)
  if (recovery) {
    const recipient = replayNudge.kind === 'messages' && replayNudge.targets[0]?.to
    if (!params.interrupt || !recipient || !recipientInterruptOwnsNotification(db, recipient)) {
      recovery.notify(notify)
    }
  } else {
    notify()
  }
  const settled =
    params.type === 'worker_done' ? settledDispatchId(replayedMutationReceipt) : undefined
  // Why: derived, since the executor's receipt rewrites drop stored hand-back targets.
  for (const target of settled ? handBackReplayTargets(db, settled) : []) {
    runtime.notifyMessageArrived(target.to, target.type)
  }
  followThroughWorkerReport(runtime, db, settled)
  return { receipt: recovery ? recovery.finish(receipt) : receipt }
}
