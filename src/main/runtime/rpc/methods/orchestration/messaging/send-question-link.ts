import type { RpcContext } from '../../../core'
import type { SendRecipientWarning } from './recipient-routing'
import { resolveOrchestrationCaller } from '../runs/run-scope'
import {
  linkActiveDispatchToQuestion,
  withQuestionLink
} from '../worker/start/worker-question-link'

type SendQuestionContext = Pick<
  RpcContext,
  | 'runtime'
  | 'orchestrationCompatibilityEvidence'
  | 'orchestrationCompatibilityCallerAuthority'
  | 'orchestrationCaller'
>

/** Links `--for <question>` on an active local Dispatch once the mail insert commits, and wraps
 *  its send receipt with the outcome. */
export function withSendDispatchQuestion(
  args: {
    ctx: SendQuestionContext
    from: string
    dispatchId: string | undefined
    forQuestion: string | undefined
    revalidateLegacyCoordinator?: () => string
  },
  withSendWarnings: <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }
): <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] } {
  const { ctx, from, dispatchId, forQuestion, revalidateLegacyCoordinator } = args
  if (forQuestion === undefined || !dispatchId) {
    return withSendWarnings
  }
  const caller = resolveOrchestrationCaller(ctx.runtime, {
    callerTerminalHandle: from,
    callerEvidence: ctx.orchestrationCompatibilityEvidence,
    callerAuthority: ctx.orchestrationCompatibilityCallerAuthority,
    callerSession: ctx.orchestrationCaller
  })
  revalidateLegacyCoordinator?.()
  return (receipt) => {
    const questionLink = linkActiveDispatchToQuestion(
      ctx.runtime.getOrchestrationDb(),
      dispatchId,
      forQuestion,
      caller
    )
    return withQuestionLink(questionLink, withSendWarnings(receipt))
  }
}
