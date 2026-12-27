// A request bound for a chat whose last turn stopped at a usage limit queues there, and the sender is
// told why it waits. After any other failure the request runs as the chat's next turn.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { chatHoldsAgentMail } from './bot-chat-mail-hold'
import type { BotRequestCommandOrigin } from '../requests/bot-request-origin'
import { BOT_REQUEST_UNREAD_NOTE } from '../requests/bot-request-pending-view'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../shared/shell/launch/shell-argument-quoting'
import { localOrchestrationCliCommand } from '../../runtime/orchestration/workers/launch/orchestration-cli-command'
import { botRequestSentNext, type BotRequestRecord } from '../requests/bot-request-view'

/** A chat a usage-limited turn holds; `home` when it is the bot's Home Chat. */
export type HeldChat = { chat: string; home: boolean }

/** The chat a request goes to, when a usage-limited turn holds it; null when none does. */
export async function failureHeldChat(
  runtime: OrcaRuntimeService,
  chat: string | null,
  home: boolean
): Promise<HeldChat | null> {
  return chat && (await chatHoldsAgentMail(runtime, chat)) ? { chat, home } : null
}

/** Where such a program reads its answers; null for a sender Orca delivers them to. */
function keptAnswersNext({ answersKeptFor }: BotRequestCommandOrigin): string | null {
  return answersKeptFor
    ? `Its answers don't wake you: Orca keeps them under your name for at least 24 hours, so read them with \`${localOrchestrationCliCommand()} orchestration inbox --terminal ${quotePosixDoubleQuotedUnlessPlain(answersKeptFor)} --full --json\` (add the --environment or --pairing-code you sent with, if any).`
    : null
}

/** The sender's next step: when a usage limit holds the chat, that the request waits and what
 *  unblocks it, instead of saying the bot has it. */
export function heldChatSentNext(
  record: BotRequestRecord,
  held: HeldChat | null | undefined,
  questionLinked: boolean
): string {
  const bot = record.toBotName
  const kept = keptAnswersNext(record)
  if (!held) {
    return kept
      ? `${bot} has it in its mail. ${kept} ${BOT_REQUEST_UNREAD_NOTE}`
      : botRequestSentNext(record, questionLinked)
  }
  const chat = held.home ? 'Home chat' : `chat ${held.chat}`
  const waits = `${bot}'s ${chat} stopped at its usage limit, so this is queued there and has not started. If it still waits once the workspace is awake and quota is available, ${bot}'s owner may need to continue the chat.`
  return record.purpose === 'status'
    ? `${waits} Nothing comes back.`
    : `${waits} ${kept ?? 'Its answer comes back as usual once it runs. Tell the asker in one line that it is waiting on that.'}`
}
