import type { z } from 'zod'
import type { OrchestrationAskResult } from '#shared/orchestration/mailbox/orchestration-ask-result'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerDispatchState } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import { clampOrchestrationAskTimeoutMs } from '../../../../shared/orchestration/mailbox/orchestration-ask-timeout'
import type { AskParams } from '../../../../shared/rpc-contract/orchestration/orchestration-params'
import { assertWorkerCanReport } from '../workers/reports/worker-report-admission'
import {
  askedQuestionReceipt,
  waitForQuestionAnswer
} from '../mailbox/questions/question-answer-delivery'

export async function askRemoteRunHome(args: {
  params: z.infer<typeof AskParams>
  runtime: OrcaRuntimeService
  signal?: AbortSignal
  recordMutationReceipt?: (receipt: unknown) => void
  from: string
  paneKey: string
  dispatchId: string
  taskId: string
  workerState: WorkerDispatchState
  senderUnverified: boolean
  /** Re-read at admission; for a restart-reissued handle it comes from the recovered incarnation. */
  processIncarnation: () => string | null
  /** A restart-recovered asker, re-proved before a wait takes its answer. */
  callerCurrent?: () => boolean
}): Promise<OrchestrationAskResult> {
  const db = args.runtime.parts.orchestration.getOrchestrationDb()
  const timeoutMs = clampOrchestrationAskTimeoutMs(args.params.timeoutMs)
  assertWorkerCanReport({
    dispatchId: args.dispatchId,
    from: args.from,
    workerState: args.workerState,
    processCurrent: db.remoteAuthority.isRemoteAttachmentProcessCurrent({
      dispatchId: args.dispatchId,
      paneKey: args.paneKey,
      processIncarnation: args.processIncarnation()
    })
  })
  const options =
    args.params.options
      ?.split(',')
      .map((option) => option.trim())
      .filter(Boolean) ?? []
  const resume = args.params.resume
  if (resume) {
    const existing = db.remoteQuestions.getRemoteQuestion(resume)
    if (!existing || existing.dispatch_id !== args.dispatchId) {
      throw new OrchestrationError(
        'question_not_found',
        `Question ${resume} does not belong to this remote Dispatch.`
      )
    }
  }
  const questionId =
    resume ??
    db.relayQueue.enqueueFederationRelay({
      dispatchId: args.dispatchId,
      direction: 'to_home',
      kind: 'question',
      payload: JSON.stringify({
        from: args.from,
        ...(args.senderUnverified ? {} : { senderKnown: true }),
        subject: 'Question',
        body: args.params.question as string,
        type: 'question',
        priority: 'normal',
        threadId: null,
        payload: JSON.stringify({
          taskId: args.taskId,
          dispatchId: args.dispatchId,
          question: args.params.question,
          options
        })
      }),
      remoteQuestion: true
    }).message_id
  if (!resume && args.params.wait === false) {
    return askedQuestionReceipt(questionId, args.recordMutationReceipt)
  }
  return waitForQuestionAnswer({
    runtime: args.runtime,
    questionId,
    readQuestion: () => db.remoteQuestions.getRemoteQuestion(questionId),
    closedMessage: `Question ${questionId} closed because its remote Dispatch is inactive.`,
    timeoutMs,
    signal: args.signal,
    recordMutationReceipt: args.recordMutationReceipt,
    callerCurrent: args.callerCurrent
  })
}
