// A bot automation run's result: when its turn ends, its last message goes to the bot's Chat, a channel, a Linear issue, or nowhere.
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { Bot } from '../../shared/bot-types'
import {
  CONNECTOR_CLIENT_LIMITS,
  type ConnectorBotPostAnswer,
  type ConnectorTurnFor
} from '../../shared/connectors/connector-cloud-contract'
import { botTurnFor } from './bot-turn-for'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import type { ConnectorBotPostBody } from '../connector-cloud/connector-replies'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { missedItsThread, type AutomationLaunch } from '../automations/launch/automation-launch'
import { automationRunOperationId } from '../automations/launch/automation-run-operation'
import type { BotRunResults } from '../automations/bot-automation-launch'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  alertBotCouldNotStart,
  BOT_COULD_NOT_FINISH_COPY,
  notifyBotCouldNotFinish,
  runtimeBotOwnerNotice,
  type BotOwnerNoticeDeps
} from './bot-could-not-finish'
import { runtimeBotRunStillWaiting, runtimeBotRunWorkerReader } from './bot-run-worker-watch'
import { chatTookRunResult } from './bot-automation-sessions'
import { botSessionAgent } from './bot-preamble'
import { requireStructuredHost, runtimeBotChats } from './bot-chat-session'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { runtimeBotRunNotStarted, showBotRunNotStarted } from './bot-run-not-started'
import { isQuietBotResult, quietBotResultText } from '../../shared/bot-quiet-result'
import { structuredAgentSessionRefusalLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { ANSWERED_TOGETHER_NOTICE } from '../../shared/automations/history/automation-run-answered-together'
import * as resultNote from './bot-run-result-note'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { automationHome } from './bot-conversation-acts-for'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { resultPlaceValue } from '../automations/bot-automation-place-refs'
import { botTurnFailureFields } from './bot-turn-failure-fields'
import { watchBotTurnEnds, type BotRunUnavailable, type BotTurnEnd } from './bot-run-turn-watch'
import { orcaSignInServer } from './orca-sign-in-server'
import {
  hostNotSignedIn,
  orcaCloudNeedsSignIn,
  serverSignInSteps,
  type OrcaSignInServer
} from '../../shared/bots/host-orca-sign-in'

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
    /** Live provider of the run's session; absent falls back to `bot.agent`. */
    sessionProvider?: (sessionId: string) => string | undefined
  }

export type BotRunResult = {
  automation: Pick<Automation, 'id' | 'name' | 'dtstart' | 'bot'>
  run: Pick<AutomationRun, 'id' | 'trigger' | 'createdAt'>
  bot: Bot
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo' | 'letBotReact'> & {
    /** A run that answers in its event's thread without taking it: its result is posted there. */
    threadPost?: ConversationKey
  }
  /** The conversation the run went to. */
  sessionId: string
  ended: BotTurnEnd
}

const COPY = {
  failed: (outcome: string) => `The bot's turn ended without finishing (${outcome}).`,
  emptyResult: "The bot's turn ended with no message to deliver.",
  chatResult: (automation: string, message: string) => `Result of "${automation}":\n\n${message}`,
  cloudOff: "Orca Cloud isn't connected, so the result wasn't posted.",
  signedOut: (place: string, server: OrcaSignInServer, botName: string) => {
    const steps = serverSignInSteps(server, botName, 'owner')
    return steps
      ? `Not posted to ${place}. ${hostNotSignedIn(server)}. ${steps}`
      : `Not posted to ${place}: this computer isn't signed in to Orca Cloud.`
  },
  postFailed: "The result couldn't be posted.",
  chatFailed: "The result couldn't be sent to the bot's Chat.",
  notInThread:
    "Orca Cloud didn't link this event to a thread, so the result stayed in this run's conversation.",
  unavailable: {
    removed:
      "This run's message was removed from the Chat before it was sent, so no result was sent.",
    edited: "This run's message was edited in the Chat before it was sent, so no result was sent.",
    shared: ANSWERED_TOGETHER_NOTICE,
    unattributed:
      "Orca couldn't tell which reply in the Chat was this run's, so no result was sent.",
    unread: "Orca couldn't read how this run's turn ended, so no result was sent."
  } satisfies Record<BotRunUnavailable, string>
}

/** Delivers a finished run's result and says how the run ended. */
export async function deliverBotRunResult(
  deps: BotRunDeliveryDependencies,
  result: BotRunResult
): Promise<BotRunCompletion> {
  const { automation, bot, target, ended } = result
  const failNotDelivered = async (
    error: string,
    outputSnapshot: BotRunCompletion['outputSnapshot'],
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
    return { status: 'dispatch_failed', outputSnapshot, error }
  }
  if ('unavailable' in ended && ended.unavailable === 'shared') {
    return { status: 'completed', outputSnapshot: null, error: COPY.unavailable.shared }
  }
  if ('unavailable' in ended) {
    return failNotDelivered(COPY.unavailable[ended.unavailable], null)
  }
  if (ended.outcome !== 'success') {
    notifyBotCouldNotFinish(
      deps,
      bot,
      automation,
      {
        title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
        body: BOT_COULD_NOT_FINISH_COPY.turnEnded(automation.name),
        phone: false
      },
      result.sessionId
    )
    const agent = botSessionAgent(bot.agent, deps.sessionProvider?.(result.sessionId))
    const { error = COPY.failed(ended.outcome), ...failed } = botTurnFailureFields(ended, agent)
    await resultNote.leave(deps, result, 'couldNotFinish', ended.message.trim() || error)
    const why =
      ended.error ??
      structuredAgentSessionRefusalLine(ended.refusal, tuiAgentDisplayName(agent) ?? undefined)
    return { status: 'dispatch_failed', ...failed, error: why ?? error }
  }
  const raw = ended.message.trim()
  const quiet = isQuietBotResult(raw)
  const message = quiet ? '' : quietBotResultText(raw)
  const outputSnapshot = message
    ? { format: 'plain_text' as const, content: message, capturedAt: Date.now(), truncated: false }
    : null
  const completed: BotRunCompletion = { status: 'completed', outputSnapshot }
  if (quiet) {
    return completed
  }
  const { resultsTo } = target
  if (missedItsThread(automation, result.run, resultsTo)) {
    return failNotDelivered(COPY.notInThread, outputSnapshot)
  }
  // A run with nowhere to post or already running in the Chat needs no delivery.
  if (resultsTo === 'none' || (resultsTo === 'chat' && target.runsIn === 'chat')) {
    return completed
  }
  if (!message) {
    return failNotDelivered(COPY.emptyResult, outputSnapshot)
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
        return failNotDelivered(posted ? COPY.postFailed : COPY.cloudOff, outputSnapshot)
      }
      await resultNote.noteNotices(deps.noteToRun, result, posted.value.notices)
    }
    return completed
  }
  if (resultNote.takesNote(target)) {
    const noted = await resultNote.leave(deps, result, 'finished', message)
    return noted.error
      ? failNotDelivered(noted.error, outputSnapshot, { skipNote: true })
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
      return failNotDelivered(COPY.chatFailed, outputSnapshot)
    }
  }
  const text = capAnswer(message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
  const postId = result.run.id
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
      .noteToRun(result.sessionId, `result-not-posted:${result.run.id}`, error)
      .catch((noteError: unknown) =>
        console.warn('[bots] could not note an unposted result in its run', noteError)
      )
    return failNotDelivered(error, outputSnapshot)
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
    return failNotDelivered(posted ? COPY.postFailed : COPY.cloudOff, outputSnapshot)
  }
  await resultNote.noteNotices(deps.noteToRun, result, posted.value?.notices)
  return completed
}

export function runtimeBotRunResults(runtime: OrcaRuntimeService): BotRunResults {
  const chats = runtimeBotChats(runtime)
  return {
    watch: async () =>
      watchBotTurnEnds(await requireStructuredHost(runtime), {
        waitForBackgroundWork: true,
        readWorkers: runtimeBotRunWorkerReader(runtime)
      }),
    stillWaiting: (input) => runtimeBotRunStillWaiting(runtime, input),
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
          postAsBot: (bot, body) => runtime.getConnectorCloud()?.postAsBot(bot.id, body) ?? null,
          cloudSignedOut: () => orcaCloudNeedsSignIn(runtime.getConnectorCloud()?.status()),
          signInServer: () => orcaSignInServer(runtime),
          noteToRun: async (sessionId, noteId, text) =>
            writeStructuredAgentSessionOrcaNote(
              await requireStructuredHost(runtime),
              sessionId,
              noteId,
              { kind: 'status', text }
            ),
          replyInThread: resultNote.runtimeReplyInThread(runtime),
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
