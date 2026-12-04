import type { RpcContext } from '../../../core'
import type { SendRecipientWarning } from './recipient-routing'
import { resolveOrchestrationCaller } from '../runs/run-scope'
import {
  linkActiveDispatchToQuestion,
  linkWorkerToQuestion,
  withQuestionLink,
  type WorkerQuestionLink
} from '../worker/start/worker-question-link'

type SendQuestionContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
>

/** Links an active (or paired) Dispatch target to `--for <question>` on `orchestration.send`. */
export function linkSendDispatchQuestion(args: {
  ctx: SendQuestionContext
  from: string
  dispatchId: string | undefined
  forQuestion: string | undefined
  paired: boolean
  revalidateLegacyCoordinator?: () => string
}): WorkerQuestionLink | undefined {
  const { ctx, from, dispatchId, forQuestion, paired, revalidateLegacyCoordinator } = args
  if (forQuestion === undefined || !dispatchId) {
    return undefined
  }
  const db = ctx.runtime.getOrchestrationDb()
  const caller = resolveOrchestrationCaller(ctx.runtime, {
    callerTerminalHandle: from,
    callerEvidence: ctx.orchestrationCompatibilityEvidence,
    callerSession: ctx.orchestrationCaller
  })
  if (paired) {
    return linkWorkerToQuestion(db, forQuestion, caller, true)
  }
  revalidateLegacyCoordinator?.()
  return linkActiveDispatchToQuestion(db, dispatchId, forQuestion, caller, false)
}

/** Links `--for` on an active/paired send and returns a receipt wrapper carrying the link outcome. */
export function withSendDispatchQuestion(
  args: Parameters<typeof linkSendDispatchQuestion>[0],
  withSendWarnings: <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }
): <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] } {
  const questionLink = linkSendDispatchQuestion(args)
  return (receipt) => withQuestionLink(questionLink, withSendWarnings(receipt))
}

/** Attaches the paired-worker `--for` result to a forwarded `orchestration.send` receipt. */
export function withForwardedSendQuestionLink<T>(
  ctx: SendQuestionContext,
  from: string,
  forQuestion: string | undefined,
  result: T
): T {
  if (forQuestion === undefined) {
    return result
  }
  const link = linkSendDispatchQuestion({
    ctx,
    from,
    dispatchId: 'remote',
    forQuestion,
    paired: true
  })
  return withQuestionLink(link, result)
}
