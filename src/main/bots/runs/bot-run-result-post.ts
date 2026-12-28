// Posts a bot run's result where its target says and records how the delivery ended on the
// completion; shared by the live turn's delivery and an explicit redelivery of a recorded run.
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import { errorMessage } from '#shared/errors/error-message'
import type {
  AutomationRun,
  AutomationRunDelivery,
  AutomationRunDeliveryState,
  AutomationRunOutputSnapshot,
  AutomationPrecheckResult
} from '#shared/automations/history/automation-run'
import {
  didAutomationPrecheckPass,
  formatAutomationArtifactCheckFailure
} from '#shared/automations/launch/automation-precheck'
import { missedItsThread } from '../../automations/launch/automation-launch'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import { automationResultNoteClientMessageId } from '#shared/bots/automations/bot-automation-result-note'
import { capAnswer } from '../../connector-cloud/connector-snapshot'
import { resultPlaceValue } from '../../automations/bot-automation-place-refs'
import * as resultNote from './bot-run-result-note'
import { BOT_RUN_RESULT_COPY as COPY } from './bot-run-result-note'
import {
  BOT_COULD_NOT_FINISH_COPY,
  notifyBotCouldNotFinish
} from '../automations/bot-could-not-finish'
import type { BotRunCompletion, BotRunDeliveryDependencies, BotRunResult } from './bot-run-results'

/** The run context a result post needs; `ended` is only the live turn's, so a redelivery of a
 *  recorded run passes the same shape without it. */
export type BotRunPostContext = Omit<BotRunResult, 'ended'>

/** The run's result target as a compact label for `delivery.target`. */
function deliveryTargetOf(
  target: BotRunResult['target'],
  noted: boolean
): 'none' | 'chat' | 'note' | 'thread' | 'owner' | 'channel' | 'linear' {
  const { resultsTo } = target
  if (resultsTo === 'none') {
    return 'none'
  }
  if (typeof resultsTo === 'object') {
    return 'channel' in resultsTo ? 'channel' : 'linear'
  }
  if (resultsTo === 'thread') {
    return 'thread'
  }
  if (resultsTo === 'owner') {
    return 'owner'
  }
  return noted ? 'note' : 'chat'
}

/** The idempotency key each target posts under, so a redelivery reuses it verbatim. */
function deliveryPostId(
  kind: ReturnType<typeof deliveryTargetOf>,
  run: Pick<AutomationRun, 'id' | 'createdAt'>
): string | undefined {
  switch (kind) {
    case 'none':
      return undefined
    case 'thread':
      return `run-result:${run.id}`
    case 'note':
      return automationResultNoteClientMessageId(run.id)
    case 'chat':
      return automationRunOperationId(run, 'run-result')
    case 'owner':
    case 'channel':
    case 'linear':
      return run.id
  }
}

function runDelivery(
  run: Pick<AutomationRun, 'id' | 'createdAt'>,
  target: BotRunResult['target'],
  sessionId: string,
  state: AutomationRunDeliveryState,
  extra?: Partial<AutomationRunDelivery>
): AutomationRunDelivery {
  const kind = deliveryTargetOf(target, resultNote.takesNote(target))
  const { resultsTo } = target
  const postId = deliveryPostId(kind, run)
  return {
    target: kind,
    state,
    at: Date.now(),
    sessionId,
    ...(postId ? { postId } : {}),
    ...(target.threadPost
      ? {
          threadPost: {
            source: target.threadPost.source,
            externalId: target.threadPost.externalId
          }
        }
      : {}),
    ...(typeof resultsTo === 'object' ? { place: resultPlaceValue(resultsTo), resultsTo } : {}),
    runsIn: target.runsIn,
    letBotReact: target.letBotReact === true,
    ...extra
  }
}

function withDelivery(
  completion: BotRunCompletion,
  delivery: AutomationRunDelivery | undefined
): BotRunCompletion {
  return delivery ? { ...completion, delivery } : completion
}

/** Posts the run's result where its target says and records how the delivery ended. Shared by
 *  the live turn's delivery and an explicit redelivery of a recorded run. */
export async function postBotRunResult(
  deps: BotRunDeliveryDependencies,
  post: BotRunPostContext,
  message: string,
  outputSnapshot: AutomationRunOutputSnapshot | null,
  turn: { backgroundTimedOut?: boolean; quiet?: boolean },
  options?: { notify?: boolean; artifactCheck?: AutomationPrecheckResult }
): Promise<BotRunCompletion> {
  const { automation, bot, target } = post
  const run = post.run
  const check = options?.artifactCheck
  const checkFields = check ? { artifactCheckResult: check } : {}
  const completed: BotRunCompletion = {
    status: 'completed',
    outputSnapshot,
    ...checkFields
  }
  const done = (
    state: AutomationRunDeliveryState,
    extra?: Partial<AutomationRunDelivery>
  ): BotRunCompletion =>
    withDelivery(completed, runDelivery(run, target, post.sessionId, state, extra))
  const failNotDelivered = async (
    error: string,
    failOptions?: { skipNote?: boolean }
  ): Promise<BotRunCompletion> => {
    if (options?.notify !== false) {
      notifyBotCouldNotFinish(
        deps,
        bot,
        automation,
        {
          title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
          body: BOT_COULD_NOT_FINISH_COPY.notDelivered(automation.name)
        },
        post.sessionId
      )
      if (!failOptions?.skipNote) {
        await resultNote.leave(deps, post, 'couldNotFinish', error)
      }
    }
    return withDelivery(
      { status: 'dispatch_failed', outputSnapshot, ...checkFields, error },
      runDelivery(run, target, post.sessionId, 'failed', { error })
    )
  }
  // A thrown or timed-out post may already have landed: record 'unknown', never auto-repost.
  const unknownNotDelivered = async (
    error: unknown,
    message?: string
  ): Promise<BotRunCompletion> => {
    const detail = message ?? errorMessage(error)
    console.warn('[bots] run result post outcome is unknown', error)
    if (options?.notify !== false) {
      notifyBotCouldNotFinish(
        deps,
        bot,
        automation,
        {
          title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
          body: BOT_COULD_NOT_FINISH_COPY.notDelivered(automation.name)
        },
        post.sessionId
      )
      await resultNote
        .leave(deps, post, 'couldNotFinish', detail)
        .catch((noteError: unknown) =>
          console.warn('[bots] could not note an unconfirmed result in its run', noteError)
        )
    }
    return withDelivery(
      { status: 'dispatch_failed', outputSnapshot, ...checkFields, error: detail },
      runDelivery(run, target, post.sessionId, 'unknown', { error: detail })
    )
  }
  // The opt-in artifact check ran after the turn's output was captured; a failure stops the run
  // at the verify stage and nothing is delivered.
  if (check && !didAutomationPrecheckPass(check)) {
    const error = formatAutomationArtifactCheckFailure(check)
    if (options?.notify !== false) {
      notifyBotCouldNotFinish(
        deps,
        bot,
        automation,
        {
          title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
          body: BOT_COULD_NOT_FINISH_COPY.notDelivered(automation.name)
        },
        post.sessionId
      )
      await resultNote
        .leave(deps, post, 'couldNotFinish', error)
        .catch((noteError: unknown) =>
          console.warn('[bots] could not note a failed artifact check in its run', noteError)
        )
    }
    return withDelivery(
      { status: 'dispatch_failed', outputSnapshot, ...checkFields, error },
      runDelivery(run, target, post.sessionId, 'skipped', {
        detail: 'artifact_check_failed',
        error
      })
    )
  }
  if (turn.backgroundTimedOut) {
    return failNotDelivered(COPY.backgroundTimedOut)
  }
  if (turn.quiet) {
    return done('not_required', { detail: 'quiet' })
  }
  const { resultsTo } = target
  if (missedItsThread(automation, post.run, resultsTo)) {
    return failNotDelivered(COPY.notInThread)
  }
  // A run with nowhere to post or already running in the Chat needs no delivery.
  if (resultsTo === 'none' || (resultsTo === 'chat' && target.runsIn === 'chat')) {
    return done('not_required')
  }
  if (!message) {
    return failNotDelivered(COPY.emptyResult)
  }
  try {
    if (resultsTo === 'thread') {
      if (target.threadPost) {
        const text = capAnswer(message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
        const posted = await deps.replyInThread(
          target.threadPost,
          `run-result:${run.id}`,
          text,
          await deps.turnForOf(post.sessionId)
        )
        if (!posted?.ok) {
          return await failNotDelivered(posted ? COPY.postFailed : COPY.cloudOff)
        }
        await resultNote.noteNotices(deps.noteToRun, post, posted.value.notices)
        return done('sent')
      }
      // The run's own conversation is the thread: its last message already answered there.
      return done('not_required', { detail: 'own_thread' })
    }
    if (resultNote.takesNote(target)) {
      const noted = await resultNote.leave(deps, post, 'finished', message)
      return await (noted.error ? failNotDelivered(noted.error, { skipNote: true }) : done('sent'))
    }
    if (resultsTo === 'chat') {
      await deps.sendToChat(
        bot,
        deps.homeOf(bot, automation.bot),
        COPY.chatResult(automation.name, message),
        resultNote.runSender(post.sessionId, automation.name),
        automationRunOperationId(run, 'run-result')
      )
      return done('sent')
    }
    const text = capAnswer(message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
    const postId = run.id
    if (resultsTo === 'owner') {
      const posted = await deps.postToOwner?.({
        botId: bot.id,
        postId,
        text,
        sessionId: post.sessionId
      })
      return await (posted?.ok
        ? done('sent')
        : failNotDelivered(posted?.message || COPY.postFailed))
    }
    if (typeof resultsTo !== 'object') {
      return await failNotDelivered(COPY.postFailed)
    }
    // The ref where the host saved one; the id or key where it saved only that.
    const place = resultPlaceValue(resultsTo)
    // Said where the result shows, not only in run history afterwards.
    if (deps.cloudSignedOut()) {
      const error = COPY.signedOut(
        'channel' in resultsTo ? 'Slack' : 'Linear',
        deps.signInServer?.(),
        bot.name
      )
      await deps
        .noteToRun(post.sessionId, `result-not-posted:${run.id}`, error)
        .catch((noteError: unknown) =>
          console.warn('[bots] could not note an unposted result in its run', noteError)
        )
      return await failNotDelivered(error)
    }
    const turnFor = 'channel' in resultsTo ? await deps.turnForOf(post.sessionId) : undefined
    const posted = await deps.postAsBot(
      bot,
      resultsTo.ref
        ? { postId, ref: resultsTo.ref, text, ...(turnFor ? { turnFor } : {}) }
        : 'channel' in resultsTo
          ? { postId, channelId: place, text, ...(turnFor ? { turnFor } : {}) }
          : { postId, issue: place, text }
    )
    if (!posted?.ok) {
      return await failNotDelivered(posted ? COPY.postFailed : COPY.cloudOff)
    }
    await resultNote.noteNotices(deps.noteToRun, post, posted.value?.notices)
    return done('sent')
  } catch (error) {
    return unknownNotDelivered(error, resultsTo === 'chat' ? COPY.chatFailed : undefined)
  }
}

// redeliverBotRunResult lives in bot-run-result-redeliver.ts; it reuses postBotRunResult above.
