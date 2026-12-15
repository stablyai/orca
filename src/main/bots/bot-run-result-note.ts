// An automation run's result as a note in its bot's Chat: the person sees it, the bot reads it later.

import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationBotTarget } from '../../shared/automations/automation-definition'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId,
  makeAutomationResultNote,
  type AutomationResultNote
} from '../../shared/bots/bot-automation-result-note'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { requireStructuredHost, type runtimeBotChats } from './bot-chat-session'
import type { Bot } from '../../shared/bot-types'
import type { BotRunResult } from './bot-run-results'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import {
  cloudConversation,
  type ConnectorTurnFor
} from '../../shared/connectors/connector-cloud-contract'
import type { ConversationKey } from '../external-conversations/external-conversation-types'

export type BotRunNoteDependencies = {
  /** An Orca note in that person's Home Chat: the agent reads it only with their next message. */
  noteToChat(bot: Bot, home: BotHomeOf, note: AutomationResultNote): Promise<unknown>
  /** Whose Home an automation's results use. */
  homeOf(bot: Bot, target: AutomationBotTarget | undefined): BotHomeOf
}

/** A run in its own conversation leaves a note in the Chat, unless the bot is to react to it. */
export function takesNote(
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo' | 'letBotReact'>
): boolean {
  return target.resultsTo === 'chat' && target.runsIn === 'new' && !target.letBotReact
}

/** Finished notes go only where the target takes a note; couldn't-finish notes go to Home Chat for
 *  every run in its own conversation (runsIn 'chat' is already there). Writing can fail; the run
 *  still ended, so its history records only the miss. */
export async function leave(
  deps: BotRunNoteDependencies,
  result: BotRunResult,
  outcome: AutomationResultNote['outcome'],
  text: string
): Promise<{ error?: string }> {
  const shouldLeave =
    outcome === 'couldNotFinish' ? result.target.runsIn === 'new' : takesNote(result.target)
  if (!shouldLeave) {
    return {}
  }
  try {
    await deps.noteToChat(
      result.bot,
      deps.homeOf(result.bot, result.automation.bot),
      botRunResultNote(result, outcome, text)
    )
    return {}
  } catch (error) {
    console.warn('[bots] could not add a run result note to the Chat', error)
    return { error: "The result couldn't be added to the bot's Chat." }
  }
}

function botRunResultNote(
  { automation, bot, run, sessionId }: BotRunResult,
  outcome: AutomationResultNote['outcome'],
  result: string
): AutomationResultNote {
  return makeAutomationResultNote({
    automationId: automation.id,
    automationName: automation.name,
    botName: bot.name,
    runId: run.id,
    sessionId,
    trigger: hasAutomationSchedule(automation) ? 'schedule' : 'event',
    outcome,
    result,
    at: Date.now()
  })
}

export function runtimeNoteToChat(
  runtime: OrcaRuntimeService,
  chats: ReturnType<typeof runtimeBotChats>
): BotRunNoteDependencies['noteToChat'] {
  return async (bot, home, note) =>
    writeStructuredAgentSessionOrcaNote(
      await requireStructuredHost(runtime),
      await chats.ensure(bot.id, home),
      automationResultNoteClientMessageId(note.runId),
      automationResultNoteBody(note)
    )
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
    if (conversation.source === 'telegram') {
      const host = runtime.telegramHost
      if (!host) {
        return null
      }
      return host
        .deliverScheduledReply(conversation.externalId, text)
        .then((delivered) =>
          typeof delivered === 'number' && delivered > 0
            ? { ok: true, value: {} }
            : { ok: false, status: 503, error: 'telegram_delivery_failed', retryAfterMs: null }
        )
    }
    const cloud = cloudConversation(conversation)
    return cloud
      ? (runtime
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
