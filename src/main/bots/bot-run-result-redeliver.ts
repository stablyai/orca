// Re-posts a recorded bot run's result without rerunning its agent, under the idempotency keys
// the first attempt used and the routing it pinned on the delivery record.
import type { AutomationBotResultsTo } from '../../shared/automations/automation-definition'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { BOT_RUN_RESULT_COPY as COPY } from './bot-run-result-note'
import { postBotRunResult } from './bot-run-result-post'
import type {
  BotRunCompletion,
  BotRunDeliveryDependencies,
  BotRunRedelivery
} from './bot-run-results'

/** Re-posts a recorded run's result without rerunning its agent. Only runs whose delivery was
 *  recorded as failed (or never recorded on a bot run with an artifact) qualify; every post reuses
 *  the run's idempotency key, so a first attempt that secretly landed is not duplicated. */
export async function redeliverBotRunResult(
  deps: BotRunDeliveryDependencies,
  redelivery: BotRunRedelivery
): Promise<BotRunCompletion> {
  const { automation, run, bot } = redelivery
  const delivery = run.delivery
  const message = run.outputSnapshot?.content.trim() ?? ''
  if (!message) {
    return {
      status: 'dispatch_failed',
      error: COPY.emptyResult,
      delivery: {
        target: delivery?.target ?? 'unknown',
        state: 'failed',
        at: Date.now(),
        error: COPY.emptyResult
      }
    }
  }
  // The routing the first attempt resolved is pinned on the delivery record, so a later edit to
  // the automation's bot target cannot redirect the repost.
  const resultsTo: AutomationBotResultsTo =
    delivery?.resultsTo ??
    (delivery?.target === 'thread'
      ? 'thread'
      : delivery?.target === 'owner'
        ? 'owner'
        : delivery?.target === 'chat' || delivery?.target === 'note'
          ? 'chat'
          : (automation.bot?.resultsTo ?? 'chat'))
  const target = {
    runsIn: delivery?.runsIn ?? automation.bot?.runsIn ?? 'new',
    resultsTo,
    letBotReact: delivery?.letBotReact ?? automation.bot?.letBotReact === true,
    ...(delivery?.threadPost
      ? {
          threadPost: {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery record's source was written from a real ConversationKey.
            source: delivery.threadPost.source as ConversationKey['source'],
            externalId: delivery.threadPost.externalId
          }
        }
      : {})
  }
  const sessionId = redelivery.sessionId ?? delivery?.sessionId ?? ''
  return postBotRunResult(
    deps,
    {
      automation,
      run,
      bot,
      target,
      sessionId
    },
    message,
    run.outputSnapshot ?? null,
    {},
    { notify: false }
  )
}
