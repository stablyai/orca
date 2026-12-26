// Send to bot's one step on the phone, as on the desktop: a new chat with the bot, the task's link and
// note as its first message.
import { formatBotTaskHandoff, type BotTask } from '../../../../src/shared/bots/bot-task-handoff'
import { readAgentSessionErrorRefusal } from '../../../../src/shared/agent-session/failures/agent-session-write-failure'
import { translate } from '../../i18n/mobile-i18n'
import { mobileAgentSessionRefusalText } from '../../session/native-chat/agent-session/mobile-agent-session-refusal-text'
import { sendMobileStructuredAgentSessionMessage } from '../../session/native-chat/agent-session/mobile-structured-agent-session-send'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { botFailureMessage } from '../core/bot-failure-message'
import { botSessionStart } from '../core/bot-sheet-operations'
import type { PhoneBot } from '../core/host-bots-operations'
import { readHostBots } from '../core/host-bots-read'
import type { TaskBotComputer } from './task-bot-hosts'

export type SendTaskOutcome =
  | { ok: true; bot: PhoneBot; sessionId: string }
  /** Why it wasn't sent, for the picker to show over the kept note. */
  | { ok: false; failure: string }

const REVALIDATE_TIMEOUT_MS = 10_000

/** One picker's Send. Null for a second tap while its send is out. */
export function createTaskSend(): (
  ...args: Parameters<typeof sendTaskToBot>
) => Promise<SendTaskOutcome | null> {
  let sending = false
  return async (...args) => {
    if (sending) {
      return null
    }
    sending = true
    try {
      return await sendTaskToBot(...args)
    } finally {
      sending = false
    }
  }
}

async function sendTaskToBot(
  { client, hostKey }: TaskBotComputer,
  picked: Pick<PhoneBot, 'id' | 'name'>,
  task: BotTask,
  note: string
): Promise<SendTaskOutcome> {
  const names = { bot: picked.name }
  const notSent: SendTaskOutcome = {
    ok: false,
    failure: translate('bots.sendTask.notSent', "Couldn't send this to {{bot}}. Try again.", names)
  }
  const message = formatBotTaskHandoff(task, note)
  if (!message) {
    return notSent
  }
  // The pick can be minutes old: the bot may be deleted, paused or out of reach since.
  const listed = await readHostBots(client, hostKey, {
    timeoutMs: REVALIDATE_TIMEOUT_MS,
    budgetSpansConnect: true,
    failWhenDisconnected: true
  })
  const bot =
    listed.kind === 'bots' ? listed.bots.find((entry) => entry.id === picked.id) : undefined
  if (!bot || bot.paused) {
    return {
      ok: false,
      failure: translate(
        'bots.sendTask.unavailable',
        "{{bot}} can't take this now. Pick another bot.",
        names
      )
    }
  }
  let sessionId: string
  try {
    const reply = await botSessionStart.request(
      client,
      { botId: bot.id },
      { failWhenDisconnected: true }
    )
    sessionId = botSessionStart.interpret(reply).sessionId
  } catch (error) {
    const refusal = readAgentSessionErrorRefusal(error)
    return {
      ok: false,
      failure:
        botFailureMessage(error) ??
        (refusal
          ? mobileAgentSessionRefusalText(refusal, translate)
          : translate('bots.chatStartFailed', 'Couldn’t start the chat'))
    }
  }
  const outcome = await sendMobileStructuredAgentSessionMessage({
    client,
    sessionId,
    // The chat was made just now, so there is no fence read to send with.
    expectedRuntimeFence: null,
    text: message,
    attachments: [],
    clientMessageId: structuredSessionOperationId(),
    onError: () => {}
  })
  // A refused message leaves the empty chat, which its host gives back as the next new one. An
  // unconfirmed one may have arrived, so its chat opens instead of a retry sending it twice.
  return outcome === 'rejected' ? notSent : { ok: true, bot, sessionId }
}
