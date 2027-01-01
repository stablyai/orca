// An automation run's result as a note in its bot's Chat: the person sees it, the bot reads it later.

import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { hasAutomationSchedule } from '#shared/automation-event-triggers'
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId,
  makeAutomationResultNote,
  type AutomationResultNote
} from '#shared/bots/automations/bot-automation-result-note'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import {
  botChatTakingMail,
  botChatTakingMailNow
} from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { recordedAutomationHome } from '../access/bot-conversation-acts-for'
import { requireStructuredHost, type runtimeBotChats } from '../chats/bot-chat-session'
import type { Bot } from '#shared/bot-types'
import { BOT_FAILURE_COPY } from '#shared/bots/core/bot-failure-copy'
import type { BotRunResult } from './bot-run-results'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import { sameBotHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import {
  cloudConversation,
  type ConnectorTurnFor
} from '#shared/connectors/connector-cloud-contract'
import { ANSWERED_TOGETHER_NOTICE } from '#shared/automations/history/automation-run-answered-together'
import {
  hostNotSignedIn,
  serverSignInSteps,
  type OrcaSignInServer
} from '#shared/bots/hosts/host-orca-sign-in'
import type { BotRunUnavailable } from './bot-run-turn-watch'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import { enqueueLocalConversationPost } from '../../local-connectors/post-to-owner'

export const BOT_RUN_RESULT_COPY = {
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
  backgroundTimedOut:
    'Background work did not finish within 30 minutes, so this run finished with its latest update.',
  unavailable: {
    removed:
      "This run's message was removed from the Chat before it was sent, so no result was sent.",
    stopped: BOT_FAILURE_COPY.groupTurnInactive,
    edited: "This run's message was edited in the Chat before it was sent, so no result was sent.",
    shared: ANSWERED_TOGETHER_NOTICE,
    unattributed:
      "Orca couldn't tell which reply in the Chat was this run's, so no result was sent.",
    unread: "Orca couldn't read how this run's turn ended, so no result was sent."
  } satisfies Record<BotRunUnavailable, string>
}

export type BotRunNoteDependencies = {
  /** An Orca note in that person's Home Chat: the agent reads it only with their next message. */
  noteToChat(
    bot: Bot,
    home: BotHomeOf,
    note: AutomationResultNote,
    reportChatId?: string
  ): Promise<unknown>
  /** Whose Home an automation's results use. */
  homeOf(bot: Bot, target: AutomationBotTarget | undefined): BotHomeOf
}

/** A run in its own conversation leaves a note in the Chat, unless the bot is to react to its words. */
export function takesNote(
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo' | 'letBotReact'>,
  words: string
): boolean {
  return target.resultsTo === 'chat' && target.runsIn === 'new' && (!target.letBotReact || !words)
}

/** Finished notes go only where the target takes a note; couldn't-finish notes go to Home Chat for
 *  every run in its own conversation (runsIn 'chat' is already there). Writing can fail; the run
 *  still ended, so its history records only the miss. */
export async function leave(
  deps: BotRunNoteDependencies,
  result: BotRunResult,
  outcome: AutomationResultNote['outcome'],
  text: string,
  resultWithPages?: string
): Promise<{ error?: string }> {
  const shouldLeave =
    outcome === 'couldNotFinish' ? result.target.runsIn === 'new' : takesNote(result.target, text)
  if (!shouldLeave) {
    return {}
  }
  const reportChatId = result.target.reportChatId
  try {
    await deps.noteToChat(
      result.bot,
      deps.homeOf(result.bot, result.automation.bot),
      botRunResultNote(result, outcome, text, resultWithPages),
      reportChatId
    )
    return {}
  } catch (error) {
    console.warn('[bots] could not add a run result note to the Chat', error)
    if (reportChatId) {
      return {
        error: `Could not deliver the report to chat:${reportChatId}. Check that the chat is still open and belongs to this bot.`
      }
    }
    return { error: "The result couldn't be added to the bot's Chat." }
  }
}

function botRunResultNote(
  { automation, bot, run, sessionId, target }: BotRunResult,
  outcome: AutomationResultNote['outcome'],
  result: string,
  resultWithPages?: string
): AutomationResultNote {
  const note = {
    automationId: automation.id,
    automationName: automation.name,
    botName: bot.name,
    runId: run.id,
    sessionId,
    trigger: hasAutomationSchedule(automation) ? 'schedule' : 'event',
    outcome,
    result,
    resultWithPages,
    at: Date.now()
  } satisfies AutomationResultNote
  // A named destination receives the report itself. Home Chat keeps its bounded summary.
  return target.reportChatId && outcome === 'finished' ? note : makeAutomationResultNote(note)
}

export async function resolveReportChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  id: string,
  home: BotHomeOf
) {
  const chat = await botChatTakingMail(runtime, bot, id)
  const destinationHome = recordedAutomationHome(runtime, bot, { chat: { sessionId: id } })
  return chat && destinationHome && sameBotHome(destinationHome, home) ? chat : null
}

export function runtimeNoteToChat(
  runtime: OrcaRuntimeService,
  chats: ReturnType<typeof runtimeBotChats>
): BotRunNoteDependencies['noteToChat'] {
  return async (bot, home, note, reportChatId) => {
    let sessionId: string
    if (reportChatId) {
      const chat = await resolveReportChat(runtime, bot, reportChatId, home)
      if (!chat) {
        throw new Error('Report chat unavailable')
      }
      sessionId = chat.sessionId
    } else {
      sessionId = await chats.ensure(bot.id, home)
    }
    await writeStructuredAgentSessionOrcaNote(
      await requireStructuredHost(runtime),
      sessionId,
      automationResultNoteClientMessageId(note.runId),
      automationResultNoteBody(note),
      reportChatId
        ? () => {
            const live = botChatTakingMailNow(runtime, bot, reportChatId)
            const destinationHome = recordedAutomationHome(runtime, bot, {
              chat: { sessionId: reportChatId }
            })
            if (
              live?.sessionId !== sessionId ||
              !destinationHome ||
              !sameBotHome(destinationHome, home)
            ) {
              throw new Error('Report chat unavailable')
            }
          }
        : undefined
    )
  }
}

export function runtimeReplyInThread(
  runtime: OrcaRuntimeService
): (
  conversation: ConversationKey,
  replyId: string,
  text: string,
  turnFor: ConnectorTurnFor
) => Promise<ConnectorResult<{ notices?: string[] }>> | null {
  return (conversation, replyId, text, turnFor) => {
    if (localReplyAccount(conversation)) {
      return enqueueLocalConversationPost(runtime, {
        conversation,
        postId: replyId,
        text
      }).then((saved) =>
        saved
          ? { ok: true, value: {} }
          : { ok: false, status: 503, error: 'local_delivery_failed', retryAfterMs: null }
      )
    }
    const cloud = cloudConversation(conversation)
    return cloud
      ? (runtime.parts.bots
          .getConnectorCloud()
          ?.reply({ replyId, conversation: cloud, turnId: Date.now(), text, turnFor }) ?? null)
      : null
  }
}

/** The run's conversation as the Chat shows the sender of its result. */
export function runSender(sessionId: string, name: string): AgentMessageSource {
  return {
    kind: 'agent',
    senders: isOrcaSessionId(sessionId)
      ? [
          {
            party: {
              address: formatOrcaSessionAddress(sessionId),
              terminalHandle: null,
              orcaSessionId: sessionId
            },
            name
          }
        ]
      : [],
    orchestration: null
  }
}

/** Why the result can't wake an Orca bot it mentions, said in the run where it shows. */
export async function noteNotices(
  noteToRun: (sessionId: string, noteId: string, text: string) => Promise<unknown>,
  result: Pick<BotRunResult, 'sessionId' | 'run'>,
  notices: readonly string[] | undefined
): Promise<void> {
  if (!notices?.length) {
    return
  }
  await noteToRun(result.sessionId, `result-notices:${result.run.id}`, notices.join('\n')).catch(
    (noteError: unknown) =>
      console.warn('[bots] could not note a result’s notices in its run', noteError)
  )
}
