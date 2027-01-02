// A bot automation run's result: when its turn ends, its last message goes to the bot's Chat, a channel, a Linear issue, or nowhere.
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type {
  Automation,
  AutomationBotTarget
} from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import {
  CONNECTOR_CLIENT_LIMITS,
  type ConnectorBotPostAnswer,
  type ConnectorTurnFor
} from '../../../shared/connectors/connector-cloud-contract'
import { botTurnFor } from '../turns/bot-turn-for'
import { capAnswer } from '../../connector-cloud/connector-snapshot'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import type { ConnectorBotPostBody } from '../../connector-cloud/connector-replies'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import { missedItsThread, type AutomationLaunch } from '../../automations/launch/automation-launch'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import type { BotRunResults } from '../../automations/bot-automation-launch'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  alertBotCouldNotStart,
  BOT_COULD_NOT_FINISH_COPY,
  notifyBotCouldNotFinish,
  runtimeBotOwnerNotice,
  type BotOwnerNoticeDeps
} from '../automations/bot-could-not-finish'
import { chatTookRunResult } from './bot-automation-sessions'
import { botSessionAgent } from '../turns/bot-preamble'
import { requireStructuredHost, runtimeBotChats } from '../chats/bot-chat-session'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { runtimeBotRunNotStarted, showBotRunNotStarted } from './bot-run-not-started'
import { isQuietBotResult, quietBotResultText } from '../../../shared/bot-quiet-result'
import { structuredAgentSessionRefusalLine } from '../../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { formatAgentTypeLabel } from '../../../shared/agent-status/presentation/agent-type-label'
import * as resultNote from './bot-run-result-note'
import { BOT_RUN_RESULT_COPY as COPY } from './bot-run-result-note'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { automationHome } from '../access/bot-conversation-acts-for'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { resultPlaceValue } from '../../automations/bot-automation-place-refs'
import { postToLocalResultPlace, resultPlaceApp } from './bot-result-place'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { botTurnFailureFields } from '../turns/bot-turn-failure-fields'
import {
  automationRunProviderDetail,
  type AutomationRunExtraFailureCode
} from '../../../shared/automations/history/automation-run-failure-copy'
import { watchBotTurnEnds, type BotRunUnavailable, type BotTurnEnd } from './bot-run-turn-watch'
import {
  postToOwner,
  type PostToOwnerInput,
  type PostToOwnerResult
} from '../../local-connectors/post-to-owner'
import { orcaSignInServer } from '../hosts/orca-sign-in-server'
import {
  orcaCloudNeedsSignIn,
  type OrcaSignInServer
} from '../../../shared/bots/hosts/host-orca-sign-in'

export type BotRunCompletion = Awaited<NonNullable<AutomationLaunch['completion']>>

export type BotRunDeliveryDependencies = BotOwnerNoticeDeps &
  resultNote.BotRunNoteDependencies & {
    sendToChat(
      bot: Bot,
      home: BotHomeOf,
      text: string,
      from: AgentMessageSource,
      messageId: string
    ): Promise<unknown>
    /** Null when Orca Cloud is not connected. */
    postAsBot(
      bot: Bot,
      body: ConnectorBotPostBody
    ): Promise<ConnectorResult<ConnectorBotPostAnswer>> | null
    /** This host is signed out of Orca, so nothing posts through Orca Cloud. */
    cloudSignedOut(): boolean
    /** This host's name when it is a headless server, whose signed-out note says how it signs in. */
    signInServer?(): OrcaSignInServer
    /** An Orca note in the run's own conversation, where its result shows. */
    noteToRun(sessionId: string, noteId: string, text: string): Promise<unknown>
    /** The bot's words in an event's thread through the run's own cloud conversation, linking no
     *  chat; null when Orca Cloud is not connected. */
    replyInThread(
      conversation: ConversationKey,
      replyId: string,
      text: string,
      turnFor: ConnectorTurnFor
    ): Promise<ConnectorResult<{ notices?: string[] }>> | null
    /** Whom the run's conversation acts for, so its Slack post counts as them (bot-turn-for.ts). */
    turnForOf(sessionId: string): Promise<ConnectorTurnFor>
    /** Posts directly to the bot's paired desktop owner DM through the shared reply outbox. */
    postToOwner?(input: PostToOwnerInput): Promise<PostToOwnerResult>
    /** Posts to a group in a chat app on this computer, or returns Orca Cloud's refusal; null means the normal cloud post goes ahead. */
    postToLocalPlace?(
      bot: Bot,
      place: Extract<AutomationBotTarget['resultsTo'], { channel: string }>,
      post: { postId: string; text: string; sessionId: string }
    ): ReturnType<typeof postToLocalResultPlace>
    /** Live provider of the run's session; absent falls back to `bot.agent`. */
    sessionProvider?: (sessionId: string) => string | undefined
  }

export type BotRunResult = {
  automation: Pick<Automation, 'id' | 'name' | 'dtstart' | 'bot'>
  run: Pick<AutomationRun, 'id' | 'trigger' | 'createdAt' | 'resultsTo'>
  bot: Bot
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo' | 'letBotReact'> & {
    /** A run that answers in its event's thread without taking it: its result is posted there. */
    threadPost?: ConversationKey
  }
  /** The conversation the run went to. */
  sessionId: string
  ended: BotTurnEnd
}

const BOT_UNAVAILABLE_CODES: Record<
  Exclude<BotRunUnavailable, 'shared'>,
  AutomationRunExtraFailureCode
> = {
  removed: 'botMessageRemoved',
  stopped: 'botMessageStopped',
  edited: 'botMessageEdited',
  unattributed: 'botResultUnattributed',
  unread: 'botResultUnread'
}

/** Delivers a finished run's result and says how the run ended. */
export async function deliverBotRunResult(
  deps: BotRunDeliveryDependencies,
  result: BotRunResult
): Promise<BotRunCompletion> {
  const { automation, bot, target, ended } = result
  // result_unavailable: never another turn's answer in its place.
  if ('unavailable' in ended) {
    if (ended.unavailable === 'shared') {
      // Its prompt was handled in that turn; only its own result post is skipped.
      return { status: 'completed', outputSnapshot: null, error: COPY.unavailable.shared }
    }
    return {
      status: 'dispatch_failed',
      error: COPY.unavailable[ended.unavailable],
      errorCode: BOT_UNAVAILABLE_CODES[ended.unavailable]
    }
  }
  if (ended.outcome !== 'success') {
    notifyBotCouldNotFinish(
      deps,
      bot,
      automation,
      {
        title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
        body: BOT_COULD_NOT_FINISH_COPY.turnEnded(automation.name),
        ...(ended.gaveUpWait ? {} : { phone: false as const })
      },
      result.sessionId
    )
    const agent = botSessionAgent(bot.agent, deps.sessionProvider?.(result.sessionId))
    const { error = COPY.failed(ended.outcome), ...failed } = botTurnFailureFields(ended, agent)
    await resultNote.leave(deps, result, 'couldNotFinish', ended.message.trim() || error)
    const why =
      ended.error ?? structuredAgentSessionRefusalLine(ended.refusal, formatAgentTypeLabel(agent))
    return {
      status: 'dispatch_failed',
      ...failed,
      error: why ?? error,
      ...automationRunProviderDetail(ended.providerDetail, [why ?? error])
    }
  }
  const raw = ended.message.trim()
  const quiet = isQuietBotResult(raw)
  const message = quiet ? '' : quietBotResultText(raw)
  const outputSnapshot = message
    ? { format: 'plain_text' as const, content: message, capturedAt: Date.now(), truncated: false }
    : null
  const completed: BotRunCompletion = {
    status: 'completed',
    outputSnapshot
  }
  const failNotDelivered = async (
    error: string,
    errorCode: AutomationRunExtraFailureCode,
    options?: { skipNote?: boolean }
  ): Promise<BotRunCompletion> => {
    notifyBotCouldNotFinish(
      deps,
      bot,
      automation,
      {
        title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
        body: BOT_COULD_NOT_FINISH_COPY.notDelivered(automation.name)
      },
      result.sessionId
    )
    if (!options?.skipNote) {
      await resultNote.leave(deps, result, 'couldNotFinish', error)
    }
    return { status: 'dispatch_failed', outputSnapshot, error, errorCode }
  }
  /** `posted` is null when Orca Cloud is not connected. */
  const failNotPosted = (posted: unknown, errorCode: AutomationRunExtraFailureCode) =>
    posted
      ? failNotDelivered(COPY.postFailed, errorCode)
      : failNotDelivered(COPY.cloudOff, 'botCloudDisconnected')
  if (ended.backgroundTimedOut) {
    return failNotDelivered(COPY.backgroundTimedOut, 'botBackgroundTimedOut')
  }
  if (quiet) {
    return completed
  }
  const { resultsTo } = target
  if (missedItsThread(automation, result.run, resultsTo)) {
    return failNotDelivered(COPY.notInThread, 'botMissingThread')
  }
  // A run with nowhere to post or already running in the Chat needs no delivery.
  if (resultsTo === 'none' || (resultsTo === 'chat' && target.runsIn === 'chat')) {
    return completed
  }
  const pages = quietBotResultText(ended.messageWithPages ?? '')
  // Only the Chat can show a page; anywhere else an answer without words has nothing to post.
  if (!message && !(pages && resultsTo === 'chat')) {
    return failNotDelivered(COPY.emptyResult, 'botEmptyReply')
  }
  if (resultsTo === 'thread') {
    if (target.threadPost) {
      const text = capAnswer(message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
      const posted = await deps.replyInThread(
        target.threadPost,
        `run-result:${result.run.id}`,
        text,
        await deps.turnForOf(result.sessionId)
      )
      if (!posted?.ok) {
        return failNotPosted(posted, 'botThreadPostFailed')
      }
      await resultNote.noteNotices(deps.noteToRun, result, posted.value.notices)
    }
    return completed
  }
  if (resultNote.takesNote(target, message)) {
    const noted = await resultNote.leave(deps, result, 'finished', message, pages)
    return noted.error
      ? failNotDelivered(noted.error, 'botNoteDeliveryFailed', { skipNote: true })
      : completed
  }
  if (resultsTo === 'chat') {
    try {
      await deps.sendToChat(
        bot,
        deps.homeOf(bot, automation.bot),
        COPY.chatResult(automation.name, message),
        resultNote.runSender(result.sessionId, automation.name),
        automationRunOperationId(result.run, 'run-result')
      )
      return completed
    } catch (error) {
      console.warn('[bots] could not send a run result to the Chat', error)
      return failNotDelivered(COPY.chatFailed, 'botChatDeliveryFailed')
    }
  }
  const text = capAnswer(message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
  const postId = result.run.id
  if (resultsTo === 'owner') {
    const posted = await deps.postToOwner?.({
      botId: bot.id,
      postId,
      text,
      sessionId: result.sessionId
    })
    return posted?.ok
      ? completed
      : failNotDelivered(posted?.message || COPY.postFailed, 'botOwnerPostFailed')
  }
  if (typeof resultsTo !== 'object') {
    return failNotDelivered(COPY.postFailed, 'botInvalidDestination')
  }
  const local =
    'channel' in resultsTo
      ? await deps.postToLocalPlace?.(bot, resultsTo, {
          postId,
          text: message,
          sessionId: result.sessionId
        })
      : null
  if (local) {
    return local.error ? failNotDelivered(local.error, local.errorCode) : completed
  }
  // The ref where the host saved one; the id or key where it saved only that.
  const place = resultPlaceValue(resultsTo)
  // Said where the result shows, not only in run history afterwards.
  if (deps.cloudSignedOut()) {
    const error = COPY.signedOut(
      'channel' in resultsTo ? CONNECTOR_SOURCE_NAMES[resultPlaceApp(resultsTo)] : 'Linear',
      deps.signInServer?.(),
      bot.name
    )
    await deps
      .noteToRun(result.sessionId, `result-not-posted:${result.run.id}`, error)
      .catch((noteError: unknown) =>
        console.warn('[bots] could not note an unposted result in its run', noteError)
      )
    return failNotDelivered(error, 'botCloudSignedOut')
  }
  const turnFor = 'channel' in resultsTo ? await deps.turnForOf(result.sessionId) : undefined
  const posted = await deps.postAsBot(
    bot,
    resultsTo.ref
      ? { postId, ref: resultsTo.ref, text, ...(turnFor ? { turnFor } : {}) }
      : 'channel' in resultsTo
        ? { postId, channelId: place, text, ...(turnFor ? { turnFor } : {}) }
        : { postId, issue: place, text }
  )
  if (!posted?.ok) {
    return failNotPosted(posted, 'botCloudPostFailed')
  }
  await resultNote.noteNotices(deps.noteToRun, result, posted.value?.notices)
  return completed
}

export function runtimeBotRunResults(runtime: OrcaRuntimeService): BotRunResults {
  const chats = runtimeBotChats(runtime)
  return {
    watch: async () => {
      const host = await requireStructuredHost(runtime)
      return watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host })
    },
    couldNotStart: (bot, automation, notStarted) => {
      alertBotCouldNotStart(runtimeBotOwnerNotice(runtime), bot, automation)
      if (notStarted) {
        void showBotRunNotStarted(
          runtimeBotRunNotStarted(runtime, chats),
          bot,
          automationHome(runtime, bot, automation.bot),
          notStarted.destination,
          notStarted.card
        )
      }
    },
    deliver: (result) =>
      deliverBotRunResult(
        {
          sendToChat: (bot, home, text, from, messageId) =>
            chatTookRunResult(chats.sendToChat(bot.id, home, text, from, { messageId }), messageId),
          noteToChat: resultNote.runtimeNoteToChat(runtime, chats),
          homeOf: (bot, target) => automationHome(runtime, bot, target),
          postAsBot: (bot, body) =>
            runtime.parts.bots.getConnectorCloud()?.postAsBot(bot.id, body) ?? null,
          cloudSignedOut: () =>
            orcaCloudNeedsSignIn(runtime.parts.bots.getConnectorCloud()?.status()),
          signInServer: () => orcaSignInServer(runtime.parts.host),
          noteToRun: async (sessionId, noteId, text) =>
            writeStructuredAgentSessionOrcaNote(
              await requireStructuredHost(runtime),
              sessionId,
              noteId,
              { kind: 'status', text }
            ),
          replyInThread: resultNote.runtimeReplyInThread(runtime),
          postToOwner: (input) => postToOwner(runtime, input),
          postToLocalPlace: (bot, place, post) =>
            // As it is linked now: it may have been disconnected while it ran.
            postToLocalResultPlace(
              runtime,
              runtime.parts.bots.records.list().find(({ id }) => id === bot.id) ?? bot,
              place,
              post,
              async () => {
                const cloud = runtime.parts.bots.getConnectorCloud()
                return orcaCloudNeedsSignIn(cloud?.status())
                  ? undefined
                  : ((await cloud?.withConnection(async () => cloud.cloudFeatures())) ?? null)
              }
            ),
          // The host delivers the run's own result: no request to verify.
          turnForOf: (sessionId) => botTurnFor(runtime, sessionId, 'host'),
          sessionProvider: (id) =>
            getStructuredAgentSessionHost()?.deps.store.getConversation(id)?.provider,
          ...runtimeBotOwnerNotice(runtime)
        },
        result
      )
  }
}
